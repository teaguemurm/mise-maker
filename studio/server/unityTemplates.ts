import fs from 'node:fs';
import { writeFileAtomic } from './atomicFs.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveContainedPath } from './security.ts';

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
        [Tooltip("Include Unity Screen Space Overlay UI in screenshots by default.")]
        public bool includeUi = true;
        [Tooltip("Show a brief game-agnostic 'Capture saved' overlay popup after each screenshot.")]
        public bool showCapturePopup = true;

        [Header("Standalone Log Streaming")]
        [Tooltip("Forward Debug.Log info lines in standalone Development Builds (Editor logs are streamed by MiseLogStream.cs).")]
        public bool streamInfoLogs = false;

        private readonly List<float> _frameBatch = new List<float>(90);
        private float _perfFlushTimer;
        private float _heartbeatTimer = 1.2f;
        private bool _heartbeatInFlight;
        private bool _capturing;
        private string _toastTitle = string.Empty;
        private string _toastSub = string.Empty;
        private bool _toastIsError;
        private float _toastUntil;
        private GUIStyle _toastBoxStyle;
        private GUIStyle _toastTitleStyle;
        private GUIStyle _toastSubStyle;
        private Texture2D _toastBgTex;
#if !UNITY_EDITOR
        private readonly List<string> _logBatch = new List<string>(32);
        private readonly object _logLock = new object();
        private float _logFlushTimer;
#endif

        private static readonly Dictionary<string, (string label, string scene, Action<string> handler)> Checkpoints
            = new Dictionary<string, (string label, string scene, Action<string> handler)>();
        private static readonly List<string> CheckpointOrder = new List<string>();
        public static event Action<string> OnVerifyJump;
        private bool _consumedBootJump;

        public static void RegisterCheckpoint(string id, string label, Action<string> handler, string scene = "")
        {
            if (string.IsNullOrWhiteSpace(id)) return;
            string cleanId = id.Trim();
            if (!Checkpoints.ContainsKey(cleanId)) CheckpointOrder.Add(cleanId);
            Checkpoints[cleanId] = (string.IsNullOrWhiteSpace(label) ? cleanId : label.Trim(), (scene ?? string.Empty).Trim(), handler);
        }

        public static void UnregisterCheckpoint(string id)
        {
            if (string.IsNullOrWhiteSpace(id)) return;
            string cleanId = id.Trim();
            Checkpoints.Remove(cleanId);
            CheckpointOrder.Remove(cleanId);
        }

        private void Awake()
        {
            DontDestroyOnLoad(gameObject);
#if !UNITY_EDITOR
            Application.logMessageReceivedThreaded += HandleUnityLog;
#endif
        }

        private void Start()
        {
            string envJump = Environment.GetEnvironmentVariable("MISE_VERIFY_TARGET");
            if (!string.IsNullOrWhiteSpace(envJump))
            {
                _consumedBootJump = true;
                ExecuteVerifyJumpJson(envJump.Trim());
            }
        }

        private void OnDestroy()
        {
#if !UNITY_EDITOR
            Application.logMessageReceivedThreaded -= HandleUnityLog;
#endif
            if (_toastBgTex != null)
            {
                Destroy(_toastBgTex);
                _toastBgTex = null;
            }
        }

        private void ShowCaptureToast(string title, string subtitle, bool isError = false, float durationSec = 2.6f)
        {
            if (!showCapturePopup) return;
            _toastTitle = title;
            _toastSub = subtitle;
            _toastIsError = isError;
            _toastUntil = Time.realtimeSinceStartup + durationSec;
        }

        private void OnGUI()
        {
            // Never draw popup during active capture so it never contaminates the screenshot
            if (_capturing || !showCapturePopup || Time.realtimeSinceStartup >= _toastUntil || string.IsNullOrEmpty(_toastTitle))
            {
                return;
            }
            if (_toastBgTex == null)
            {
                _toastBgTex = new Texture2D(1, 1, TextureFormat.RGBA32, false);
                _toastBgTex.SetPixel(0, 0, new Color(0.095f, 0.09f, 0.082f, 0.92f));
                _toastBgTex.Apply();
            }
            if (_toastBoxStyle == null)
            {
                _toastBoxStyle = new GUIStyle(GUI.skin.box);
                _toastBoxStyle.normal.background = _toastBgTex;
                _toastBoxStyle.padding = new RectOffset(12, 12, 8, 8);
            }
            if (_toastTitleStyle == null)
            {
                _toastTitleStyle = new GUIStyle(GUI.skin.label);
                _toastTitleStyle.fontSize = 13;
                _toastTitleStyle.fontStyle = FontStyle.Bold;
            }
            if (_toastSubStyle == null)
            {
                _toastSubStyle = new GUIStyle(GUI.skin.label);
                _toastSubStyle.fontSize = 11;
                _toastSubStyle.normal.textColor = new Color(0.75f, 0.72f, 0.67f, 1f);
            }
            _toastTitleStyle.normal.textColor = _toastIsError
                ? new Color(0.91f, 0.36f, 0.34f, 1f)
                : new Color(0.24f, 0.77f, 0.49f, 1f);

            float w = Mathf.Min(320f, Screen.width - 32f);
            float h = 50f;
            var rect = new Rect(Screen.width - w - 16f, Screen.height - h - 16f, w, h);
            GUI.Box(rect, GUIContent.none, _toastBoxStyle);
            GUI.Label(new Rect(rect.x + 12f, rect.y + 7f, w - 24f, 20f), _toastTitle, _toastTitleStyle);
            GUI.Label(new Rect(rect.x + 12f, rect.y + 25f, w - 24f, 18f), _toastSub, _toastSubStyle);
        }

        private void OnApplicationQuit()
        {
            // Best-effort disconnect notification so Studio clears the Live badge promptly.
            // Use a synchronous short-timeout HttpClient send instead of a disposed UnityWebRequest.
            try
            {
                using var client = new System.Net.Http.HttpClient { Timeout = System.TimeSpan.FromMilliseconds(400) };
                using var content = new System.Net.Http.StringContent("{\\"disconnected\\":true}", Encoding.UTF8, "application/json");
                client.PostAsync($"{sidecarUrl}/api/game/live-state", content).GetAwaiter().GetResult();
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

#if !UNITY_EDITOR
            _logFlushTimer += Time.unscaledDeltaTime;
            if (_logFlushTimer >= 0.5f)
            {
                _logFlushTimer = 0f;
                FlushLogBatch();
            }
#endif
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

            var cpBuilder = new StringBuilder();
            cpBuilder.Append('[');
            for (int i = 0; i < CheckpointOrder.Count; i++)
            {
                string cid = CheckpointOrder[i];
                if (!Checkpoints.TryGetValue(cid, out var info)) continue;
                if (cpBuilder.Length > 1) cpBuilder.Append(',');
                cpBuilder.Append($"{{\\"id\\":\\"{Escape(cid)}\\",\\"label\\":\\"{Escape(info.label)}\\"");
                if (!string.IsNullOrEmpty(info.scene)) cpBuilder.Append($",\\"scene\\":\\"{Escape(info.scene)}\\"");
                cpBuilder.Append('}');
            }
            cpBuilder.Append(']');

            string json = "{"
                + $"\\"project\\":\\"{Escape(projectSlug)}\\","
                + $"\\"engine\\":\\"Unity {Escape(Application.unityVersion)}\\","
                + $"\\"level_id\\":\\"{Escape(sceneName)}\\","
                + $"\\"paused\\":{(Time.timeScale == 0f ? "true" : "false")},"
                + "\\"capabilities\\":[\\"snap_capture\\",\\"jump_to\\",\\"teleport_player\\",\\"teleport_camera\\"],"
                + $"\\"checkpoints\\":{cpBuilder},"
                + (_consumedBootJump ? "\\"consumed_boot_jump\\":true," : string.Empty)
                + $"\\"camera\\":{{\\"position\\":[{Fmt(cp.x)},{Fmt(cp.y)},{Fmt(cp.z)}],\\"rotation\\":[{Fmt(cr.x, "F1")},{Fmt(cr.y, "F1")},{Fmt(cr.z, "F1")}],\\"fov\\":{Fmt(fov, "F1")}}},"
                + $"\\"player\\":{{\\"x\\":{Fmt(pp.x)},\\"y\\":{Fmt(pp.z)},\\"elevation\\":{Fmt(pp.y)}}}"
                + "}";

            using var req = new UnityWebRequest($"{(sidecarUrl ?? string.Empty).TrimEnd('/')}/api/game/live-state", "POST");
            req.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(json));
            req.downloadHandler = new DownloadHandlerBuffer();
            req.SetRequestHeader("Content-Type", "application/json");
            req.timeout = 3;
            yield return req.SendWebRequest();

            try
            {
                if (req.result == UnityWebRequest.Result.Success)
                {
                    string resp = req.downloadHandler.text ?? string.Empty;
                    int capIdx = resp.IndexOf("\\"capture\\":", StringComparison.Ordinal);
                    if (capIdx >= 0)
                    {
                        int snapIdx = resp.IndexOf("\\"snapshot\\":", capIdx, StringComparison.Ordinal);
                        string capSlice = snapIdx > capIdx ? resp.Substring(capIdx, snapIdx - capIdx) : resp.Substring(capIdx);
                        if (capSlice.Contains("\\"includeUi\\":false")) includeUi = false;
                        else if (capSlice.Contains("\\"includeUi\\":true")) includeUi = true;
                    }
                    int cmdIdx = resp.IndexOf("\\"commands\\":[", StringComparison.Ordinal);
                    string cmdSlice = cmdIdx >= 0 ? resp.Substring(cmdIdx) : string.Empty;
                    if (cmdSlice.Contains("mise/snap_capture"))
                    {
                        bool shouldPause = cmdSlice.Contains("\\"pause\\":true");
                        bool shouldIncludeUi = !cmdSlice.Contains("\\"includeUi\\":false");
                        if (!_capturing)
                        {
                            StartCoroutine(CaptureAndUpload(pause: shouldPause, prefix: "studio", captureUiOverride: shouldIncludeUi));
                        }
                        else
                        {
                            _pendingSnapPause = shouldPause;
                            _pendingSnapIncludeUi = shouldIncludeUi;
                            _hasPendingSnap = true;
                        }
                    }
                    if (cmdSlice.Contains("mise/jump_to"))
                    {
                        ExecuteVerifyJumpJson(cmdSlice);
                    }
                    else if (cmdSlice.Contains("mise/teleport_player"))
                    {
                        TryApplyTeleportPlayerFromJson(cmdSlice);
                    }
                    else if (cmdSlice.Contains("mise/teleport_camera"))
                    {
                        TryApplyTeleportCameraFromJson(cmdSlice);
                    }
                }
            }
            finally
            {
                _heartbeatInFlight = false;
            }
        }

        private static string ExtractJsonString(string json, string key)
        {
            string token = $"\\"{key}\\":\\"";
            int idx = json.IndexOf(token, StringComparison.Ordinal);
            if (idx < 0) return string.Empty;
            int start = idx + token.Length;
            int end = json.IndexOf('"', start);
            return end > start ? json.Substring(start, end - start) : string.Empty;
        }

        private static float[] ExtractJsonFloatArray(string json, string key)
        {
            string token = $"\\"{key}\\":[";
            int idx = json.IndexOf(token, StringComparison.Ordinal);
            if (idx < 0) return null;
            int start = idx + token.Length;
            int end = json.IndexOf(']', start);
            if (end <= start) return null;
            string[] parts = json.Substring(start, end - start).Split(',');
            var vals = new List<float>(parts.Length);
            foreach (string p in parts)
            {
                if (float.TryParse(p.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out float f))
                    vals.Add(f);
            }
            return vals.Count >= 2 ? vals.ToArray() : null;
        }

        private void TryApplyTeleportPlayerFromJson(string json)
        {
            if (playerTransform == null) return;
            float[] pos = ExtractJsonFloatArray(json, "position");
            if (pos != null)
            {
                playerTransform.position = pos.Length >= 3
                    ? new Vector3(pos[0], pos[1], pos[2])
                    : new Vector3(pos[0], playerTransform.position.y, pos[1]);
            }
        }

        private void TryApplyTeleportCameraFromJson(string json)
        {
            var cam = Camera.main;
            if (cam == null) return;
            float[] pos = ExtractJsonFloatArray(json, "position");
            if (pos != null && pos.Length >= 3)
            {
                cam.transform.position = new Vector3(pos[0], pos[1], pos[2]);
            }
            float[] rot = ExtractJsonFloatArray(json, "rotation");
            if (rot != null && rot.Length >= 3)
            {
                cam.transform.eulerAngles = new Vector3(rot[0], rot[1], rot[2]);
            }
        }

        private void ExecuteVerifyJumpJson(string json)
        {
            string sceneName = ExtractJsonString(json, "scene");
            if (!string.IsNullOrEmpty(sceneName) && sceneName != GetSafeSceneName())
            {
                StartCoroutine(LoadSceneAndApplyJump(sceneName, json));
                return;
            }
            ApplyVerifyJumpInCurrentScene(json);
        }

        private IEnumerator LoadSceneAndApplyJump(string sceneName, string json)
        {
            var op = SceneManager.LoadSceneAsync(sceneName);
            if (op != null)
            {
                while (!op.isDone) yield return null;
            }
            yield return null;
            ApplyVerifyJumpInCurrentScene(json);
        }

        private void ApplyVerifyJumpInCurrentScene(string json)
        {
            string cpId = ExtractJsonString(json, "checkpoint");
            if (!string.IsNullOrEmpty(cpId) && Checkpoints.TryGetValue(cpId, out var cpInfo))
            {
                cpInfo.handler?.Invoke(json);
            }
            TryApplyTeleportPlayerFromJson(json);
            TryApplyTeleportCameraFromJson(json);
            Time.timeScale = 1f;
            OnVerifyJump?.Invoke(json);
            string label = ExtractJsonString(json, "label");
            ShowCaptureToast("Verify Jump", !string.IsNullOrEmpty(label) ? label : (!string.IsNullOrEmpty(cpId) ? cpId : GetSafeSceneName()));
        }

        private bool _hasPendingSnap;
        private bool _pendingSnapPause;
        private bool _pendingSnapIncludeUi = true;

        private IEnumerator CaptureAndUpload(bool pause, string prefix, bool? captureUiOverride = null)
        {
            _capturing = true;
            if (pause) Time.timeScale = 0f;
            bool captureUi = captureUiOverride ?? includeUi;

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
                RenderTexture rt = RenderTexture.GetTemporary(capW, capH, captureUi ? 0 : 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
                if (!captureUi && cam != null)
                {
                    var prevTarget = cam.targetTexture;
                    cam.targetTexture = rt;
                    cam.Render();
                    cam.targetTexture = prevTarget;
                }
                else
                {
                    ScreenCapture.CaptureScreenshotIntoRenderTexture(rt);
                }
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

            byte[] pngBytes = null;
            if (rawRgba == null)
            {
                // Fallback for graphics backends without AsyncGPUReadback:
                // Encode on main thread via EncodeToPNG() so RGB24/RGBA32 texture formats are handled safely.
                var tex = ScreenCapture.CaptureScreenshotAsTexture();
                capW = tex.width;
                capH = tex.height;
                pngBytes = tex.EncodeToPNG();
                Destroy(tex);
            }
            else
            {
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
                pngBytes = encodeTask.Result;
            }

            if (pngBytes == null || pngBytes.Length == 0)
            {
                Debug.LogWarning("[MiseBridge] Capture PNG encode produced empty output.");
                _capturing = false;
                yield break;
            }
            string metaJson = "{"
                + $"\\"engine\\":\\"Unity {Escape(Application.unityVersion)}\\","
                + $"\\"source\\":\\"{(string.IsNullOrEmpty(prefix) ? "hotkey" : "studio")}\\","
                + $"\\"paused_on_capture\\":{(pause ? "true" : "false")},"
                + $"\\"scene\\":\\"{Escape(sceneName)}\\","
                + $"\\"level_id\\":\\"{Escape(sceneName)}\\","
                + $"\\"viewport\\":{{\\"width\\":{capW},\\"height\\":{capH}}},"
                + $"\\"camera\\":{{\\"position\\":[{Fmt(cp.x)},{Fmt(cp.y)},{Fmt(cp.z)}],\\"rotation\\":[{Fmt(cr.x, "F1")},{Fmt(cr.y, "F1")},{Fmt(cr.z, "F1")}],\\"fov\\":{Fmt(fov, "F1")}}},"
                + $"\\"player\\":{{\\"world_pos\\":[{Fmt(pp.x)},{Fmt(pp.y)},{Fmt(pp.z)}]}},"
                + $"\\"extra\\":{{\\"fps\\":{Fmt(fps, "F0")},\\"time_scale\\":{Fmt(timeScale)},\\"include_ui\\":{(captureUi ? "true" : "false")}}}"
                + "}";

            using var req = new UnityWebRequest($"{(sidecarUrl ?? string.Empty).TrimEnd('/')}/api/captures/ingest-media", "POST");
            req.uploadHandler = new UploadHandlerRaw(pngBytes);
            req.downloadHandler = new DownloadHandlerBuffer();
            req.SetRequestHeader("Content-Type", "image/png");
            req.SetRequestHeader("X-Mise-Filename", $"{SanitizeFileStem(namePrefix)}.png");
            req.SetRequestHeader("X-Mise-Project", projectSlug);
            req.SetRequestHeader("X-Mise-Meta", Uri.EscapeDataString(metaJson));
            req.timeout = 8;
            yield return req.SendWebRequest();

            try
            {
                if (req.result != UnityWebRequest.Result.Success)
                {
                    Debug.LogWarning($"[MiseBridge] Capture upload failed ({req.responseCode}): {req.error} {req.downloadHandler?.text}");
                    ShowCaptureToast("Capture failed", req.error ?? "Mise Maker offline", isError: true, durationSec: 3.2f);
                }
                else
                {
                    Debug.Log($"[MiseBridge] Captured {namePrefix} ({pngBytes.Length / 1024} KB) -> Mise Maker");
                    ShowCaptureToast(pause ? "Paused & captured" : "Capture saved", $"{SanitizeFileStem(namePrefix)}.png -> Mise Maker");
                }
            }
            finally
            {
                _capturing = false;
                if (_hasPendingSnap)
                {
                    _hasPendingSnap = false;
                    StartCoroutine(CaptureAndUpload(pause: _pendingSnapPause, prefix: "studio", captureUiOverride: _pendingSnapIncludeUi));
                }
            }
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
#if !UNITY_EDITOR
            string level;
            if (type == LogType.Error || type == LogType.Exception || type == LogType.Assert) level = "error";
            else if (type == LogType.Warning) level = "warn";
            else if (streamInfoLogs) level = "info";
            else return;

            string entryJson = "{\\"stream\\":\\"unity\\",\\"level\\":\\"" + level + "\\",\\"source\\":\\"unity-play\\","
                + $"\\"message\\":\\"{Escape(condition)}\\","
                + $"\\"stack\\":\\"{Escape(stackTrace)}\\""
                + "}";
            lock (_logLock)
            {
                if (_logBatch.Count < 80) _logBatch.Add(entryJson);
            }
#endif
        }

#if !UNITY_EDITOR
        private void FlushLogBatch()
        {
            List<string> batch = null;
            lock (_logLock)
            {
                if (_logBatch.Count == 0) return;
                batch = new List<string>(_logBatch);
                _logBatch.Clear();
            }
            var sb = new StringBuilder(batch.Count * 200 + 64);
            sb.Append("{\\"project\\":\\"").Append(Escape(projectSlug)).Append("\\",\\"entries\\":[");
            for (int i = 0; i < batch.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append(batch[i]);
            }
            sb.Append("]}");
            StartCoroutine(PostJson($"{sidecarUrl}/api/game/logs/ingest", sb.ToString()));
        }
#endif

        private IEnumerator PostJson(string url, string json)
        {
            using var req = new UnityWebRequest(url, "POST");
            byte[] body = Encoding.UTF8.GetBytes(json);
            req.uploadHandler = new UploadHandlerRaw(body);
            req.downloadHandler = new DownloadHandlerBuffer();
            req.SetRequestHeader("Content-Type", "application/json");
            req.SetRequestHeader("X-Mise-Project", projectSlug);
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
            if (string.IsNullOrEmpty(s)) return string.Empty;
            var sb = new StringBuilder(s.Length + 8);
            foreach (char c in s)
            {
                switch (c)
                {
                    case '\\\\': sb.Append("\\\\\\\\"); break;
                    case '"': sb.Append("\\\\\\""); break;
                    case '\\n': sb.Append("\\\\n"); break;
                    case '\\r': sb.Append("\\\\r"); break;
                    case '\\t': sb.Append("\\\\t"); break;
                    default:
                        if (c < 0x20) sb.Append($"\\\\u{(int)c:x4}");
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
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
            string tmpPath = jsonPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllText(tmpPath, nextJson);
            if (File.Exists(jsonPath)) File.Replace(tmpPath, jsonPath, null);
            else File.Move(tmpPath, jsonPath);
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

export function buildMiseSceneSyncCs(dataDir = 'Assets/StreamingAssets'): string {
  const cleanDir = escapeCSharpString((dataDir || 'Assets/StreamingAssets').replace(/\\/g, '/').replace(/\/+$/, ''));
  return `#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace MiseMaker.Editor
{
    /// <summary>
    /// 1-Way Unity Scene -> Mise Maker Read-Only World Mirror exporter (2D & 3D).
    /// Automatically refreshes ${cleanDir}/Scenes/<SceneName>.scene.json whenever you save a scene in Unity
    /// (or run Mise Maker -> Export Scene Snapshot).
    /// Uses reflection for optional Physics/Physics2D/Tilemap modules so one universal script compiles
    /// cleanly in pure 2D, pure 3D, and hybrid Unity projects.
    /// Keeps all transforms in Unity-native coordinates (left-handed Y-up) so Inspector readouts,
    /// Spatial Pins, and MCP agent prompts match Unity 1:1.
    /// </summary>
    [InitializeOnLoad]
    public static class MiseSceneSync
    {
        internal const string OutputFolder = "${cleanDir}/Scenes";
        internal const string MeshCacheFolder = "${cleanDir}/Scenes/_meshes";
        private const int MaxProceduralMeshTriangles = 50000;

        private static readonly Type ImageConversionType = Type.GetType("UnityEngine.ImageConversion, UnityEngine.ImageConversionModule");
        private static readonly MethodInfo EncodeToPngMethod = ImageConversionType?.GetMethod("EncodeToPNG", BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(Texture2D) }, null);

        private static readonly Type Collider3DType = Type.GetType("UnityEngine.Collider, UnityEngine.PhysicsModule");
        private static readonly PropertyInfo Collider3DBoundsProp = Collider3DType?.GetProperty("bounds");
        private static readonly PropertyInfo Collider3DIsTriggerProp = Collider3DType?.GetProperty("isTrigger");

        private static readonly Type Collider2DType = Type.GetType("UnityEngine.Collider2D, UnityEngine.Physics2DModule");
        private static readonly PropertyInfo Collider2DBoundsProp = Collider2DType?.GetProperty("bounds");
        private static readonly PropertyInfo Collider2DIsTriggerProp = Collider2DType?.GetProperty("isTrigger");

        private static readonly Type TilemapType = Type.GetType("UnityEngine.Tilemaps.Tilemap, UnityEngine.TilemapModule");
        private static readonly PropertyInfo TilemapCellBoundsProp = TilemapType?.GetProperty("cellBounds");
        private static readonly PropertyInfo TilemapLayoutGridProp = TilemapType?.GetProperty("layoutGrid");
        private static readonly MethodInfo TilemapCompressBoundsMethod = FindNonGenericMethod(TilemapType, "CompressBounds");
        private static readonly MethodInfo TilemapGetSpriteMethod = FindNonGenericMethod(TilemapType, "GetSprite", typeof(Vector3Int));
        private static readonly MethodInfo TilemapGetTileMethod = FindNonGenericMethod(TilemapType, "GetTile", typeof(Vector3Int));

        private static readonly Type TilemapRendererType = Type.GetType("UnityEngine.Tilemaps.TilemapRenderer, UnityEngine.TilemapModule");

        private static MethodInfo FindNonGenericMethod(Type type, string name, params Type[] paramTypes)
        {
            if (type == null) return null;
            foreach (var m in type.GetMethods(BindingFlags.Public | BindingFlags.Instance))
            {
                if (m.IsGenericMethod || m.Name != name) continue;
                var ps = m.GetParameters();
                if (ps.Length != paramTypes.Length) continue;
                bool match = true;
                for (int i = 0; i < ps.Length; i++)
                {
                    if (ps[i].ParameterType != paramTypes[i]) { match = false; break; }
                }
                if (match) return m;
            }
            return null;
        }

        static MiseSceneSync()
        {
            EditorSceneManager.sceneSaved += OnSceneSaved;
        }

        private static void OnSceneSaved(Scene scene)
        {
            if (!scene.IsValid() || string.IsNullOrEmpty(scene.name)) return;
            ExportScene(scene, quiet: true);
        }

        [MenuItem("Mise Maker/Export Scene Snapshot")]
        public static void ExportActiveSceneMenu()
        {
            var scene = SceneManager.GetActiveScene();
            if (!scene.IsValid())
            {
                Debug.LogWarning("[MiseMaker] No active scene to export.");
                return;
            }
            string outPath = ExportScene(scene, quiet: false);
            if (!string.IsNullOrEmpty(outPath))
            {
                AssetDatabase.Refresh();
            }
        }

        [MenuItem("Mise Maker/Export All Open Scenes")]
        public static void ExportAllOpenScenesMenu()
        {
            int count = 0;
            for (int i = 0; i < SceneManager.sceneCount; i++)
            {
                var scene = SceneManager.GetSceneAt(i);
                if (scene.isLoaded && !string.IsNullOrEmpty(ExportScene(scene, quiet: true)))
                {
                    count++;
                }
            }
            AssetDatabase.Refresh();
            Debug.Log($"[MiseMaker] Exported {count} open Unity scene snapshot(s) to {OutputFolder}/");
        }

        /// <summary>
        /// Batchmode-safe entrypoint: Unity -batchmode -nographics -quit -executeMethod MiseMaker.Editor.MiseSceneSync.ExportActiveSceneBatch
        /// </summary>
        public static void ExportActiveSceneBatch()
        {
            var scene = SceneManager.GetActiveScene();
            if (!scene.IsValid() || string.IsNullOrEmpty(scene.path))
            {
                var scenes = AssetDatabase.FindAssets("t:Scene", new[] { "Assets/Scenes" });
                if (scenes.Length > 0)
                {
                    scene = EditorSceneManager.OpenScene(AssetDatabase.GUIDToAssetPath(scenes[0]), OpenSceneMode.Single);
                }
            }
            if (scene.IsValid())
            {
                ExportScene(scene, quiet: false);
            }
        }

        public static string ExportScene(Scene scene, bool quiet)
        {
            if (!scene.IsValid()) return null;

            var roots = scene.GetRootGameObjects();
            var exportedObjects = new List<string>(64);
            var usedIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            int spriteOrTilemapCount = 0;
            int meshCount = 0;
            Camera mainCam = null;

            string sceneName = string.IsNullOrWhiteSpace(scene.name) ? "Untitled" : scene.name;
            string sceneFileStem = SanitizeFileName(sceneName);

            foreach (var root in roots)
            {
                CollectRecursive(root, sceneFileStem, exportedObjects, usedIds, ref spriteOrTilemapCount, ref meshCount, ref mainCam);
            }

            bool is2D = (mainCam != null && mainCam.orthographic && spriteOrTilemapCount > 0 && meshCount == 0)
                || (spriteOrTilemapCount > 0 && meshCount == 0);
            string sceneId = SanitizeId(sceneName);
            string sourcePath = string.IsNullOrWhiteSpace(scene.path) ? $"Assets/Scenes/{sceneName}.unity" : scene.path.Replace("\\\\", "/");

            var sb = new StringBuilder(4096);
            sb.AppendLine("{");
            sb.AppendLine($"  \\"id\\": \\"{Escape(sceneId)}\\",");
            sb.AppendLine($"  \\"name\\": \\"{Escape(sceneName)} (Unity)\\",");
            sb.AppendLine($"  \\"dimension\\": \\"{(is2D ? "2d" : "3d")}\\",");
            sb.AppendLine("  \\"engine\\": \\"unity\\",");
            sb.AppendLine("  \\"readOnly\\": true,");
            sb.AppendLine("  \\"coordinateSystem\\": \\"left-handed\\",");
            if (is2D)
            {
                sb.AppendLine("  \\"yAxis\\": \\"up\\",");
                sb.AppendLine("  \\"pixelsPerUnit\\": 64,");
            }
            sb.AppendLine("  \\"unitSize\\": 1,");
            sb.AppendLine("  \\"rotationUnit\\": \\"deg\\",");
            sb.AppendLine($"  \\"sourceScene\\": \\"{Escape(sourcePath)}\\",");
            sb.AppendLine($"  \\"exportedAt\\": \\"{DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture)}\\",");
            sb.AppendLine("  \\"objects\\": [");
            for (int i = 0; i < exportedObjects.Count; i++)
            {
                sb.Append(exportedObjects[i]);
                sb.AppendLine(i + 1 < exportedObjects.Count ? "," : "");
            }
            sb.AppendLine("  ]");
            sb.AppendLine("}");

            Directory.CreateDirectory(OutputFolder);
            string filePath = Path.Combine(OutputFolder, $"{SanitizeFileName(sceneName)}.scene.json");
            string tmpPath = filePath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllText(tmpPath, sb.ToString(), new UTF8Encoding(false));
            if (File.Exists(filePath)) File.Replace(tmpPath, filePath, null);
            else File.Move(tmpPath, filePath);

            if (!quiet)
            {
                Debug.Log($"[MiseMaker] Exported Unity {(is2D ? "2D" : "3D")} scene mirror ({exportedObjects.Count} objects) -> {filePath}");
            }
            return filePath;
        }

        private static bool HasTag(GameObject go, string expected)
        {
            return go != null && string.Equals(go.tag, expected, StringComparison.OrdinalIgnoreCase);
        }

        private static void CollectRecursive(
            GameObject go,
            string sceneFileStem,
            List<string> outObjects,
            HashSet<string> usedIds,
            ref int spriteOrTilemapCount,
            ref int meshCount,
            ref Camera mainCam)
        {
            if (go == null || !go.activeInHierarchy) return;
            if ((go.hideFlags & HideFlags.HideInHierarchy) != 0) return;
            if (HasTag(go, "EditorOnly")) return;

            var cam = go.GetComponent<Camera>();
            var lightComp = go.GetComponent<Light>();
            var renderer = go.GetComponent<Renderer>();
            var spriteRenderer = go.GetComponent<SpriteRenderer>();
            var meshFilter = go.GetComponent<MeshFilter>();
            Component collider3D = Collider3DType != null ? go.GetComponent(Collider3DType) : null;
            Component collider2D = Collider2DType != null ? go.GetComponent(Collider2DType) : null;
            Component tilemapComp = TilemapType != null ? go.GetComponent(TilemapType) : null;
            bool isTilemapRenderer = renderer != null && TilemapRendererType != null && TilemapRendererType.IsInstanceOfType(renderer);

            if (cam != null && (mainCam == null || HasTag(go, "MainCamera"))) mainCam = cam;
            if (spriteRenderer != null || tilemapComp != null || isTilemapRenderer) spriteOrTilemapCount++;
            else if (renderer is MeshRenderer || renderer is SkinnedMeshRenderer) meshCount++;

            bool isSignificant =
                cam != null ||
                lightComp != null ||
                renderer != null ||
                tilemapComp != null ||
                collider3D != null ||
                collider2D != null ||
                HasTag(go, "Player") ||
                HasTag(go, "Enemy") ||
                HasTag(go, "Respawn");

            if (isSignificant)
            {
                outObjects.Add(SerializeObject(go, sceneFileStem, cam, lightComp, renderer, spriteRenderer, collider3D, collider2D, meshFilter, tilemapComp, usedIds));
            }

            var tr = go.transform;
            for (int i = 0; i < tr.childCount; i++)
            {
                CollectRecursive(tr.GetChild(i).gameObject, sceneFileStem, outObjects, usedIds, ref spriteOrTilemapCount, ref meshCount, ref mainCam);
            }
        }

        private static bool TryGetColliderBounds(Component comp, PropertyInfo boundsProp, out Vector3 size)
        {
            size = Vector3.zero;
            if (comp == null || boundsProp == null) return false;
            try
            {
                var b = (Bounds)boundsProp.GetValue(comp);
                if (b.size.sqrMagnitude > 0.0001f)
                {
                    size = b.size;
                    return true;
                }
            }
            catch { }
            return false;
        }

        private static bool IsColliderTrigger(Component comp, PropertyInfo isTriggerProp)
        {
            if (comp == null || isTriggerProp == null) return false;
            try { return (bool)isTriggerProp.GetValue(comp); }
            catch { return false; }
        }

        private static string SerializeObject(
            GameObject go,
            string sceneFileStem,
            Camera cam,
            Light lightComp,
            Renderer renderer,
            SpriteRenderer spriteRenderer,
            Component collider3D,
            Component collider2D,
            MeshFilter meshFilter,
            Component tilemapComp,
            HashSet<string> usedIds)
        {
            string hierarchyPath = GetHierarchyPath(go.transform);
            string baseId = SanitizeId(go.name);
            string id = baseId;
            int suffix = 2;
            while (!usedIds.Add(id))
            {
                id = $"{baseId}_{suffix++}";
            }

            string prefabPath = PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(go);
            bool isTrigger = IsColliderTrigger(collider2D, Collider2DIsTriggerProp) || IsColliderTrigger(collider3D, Collider3DIsTriggerProp);

            string assetRel = null;
            int[] spriteRect = null;
            int[] texSize = null;
            if (spriteRenderer != null && spriteRenderer.sprite != null)
            {
                assetRel = ResolveSpriteAssetRel(spriteRenderer.sprite, out spriteRect, out texSize);
            }
            else if (tilemapComp == null)
            {
                assetRel = ResolveModelAssetRel(meshFilter, renderer, sceneFileStem, id);
            }

            string kind = InferKind(go, cam, lightComp, tilemapComp != null, isTrigger);
            string shape = InferShape(go, cam, lightComp, kind);
            string color = InferColor(kind, lightComp, spriteRenderer);

            Vector3 pos = go.transform.position;
            Vector3 rot = go.transform.eulerAngles;
            Vector3 scl = go.transform.lossyScale;

            Vector3 boundsSize = Vector3.zero;
            if (renderer != null && renderer.bounds.size.sqrMagnitude > 0.0001f)
            {
                boundsSize = renderer.bounds.size;
            }
            else if (spriteRenderer != null && spriteRenderer.sprite != null && spriteRenderer.sprite.bounds.size.sqrMagnitude > 0.0001f)
            {
                boundsSize = Vector3.Scale(spriteRenderer.sprite.bounds.size, new Vector3(Mathf.Abs(scl.x), Mathf.Abs(scl.y), Mathf.Abs(scl.z)));
            }
            else if (!TryGetColliderBounds(collider2D, Collider2DBoundsProp, out boundsSize))
            {
                TryGetColliderBounds(collider3D, Collider3DBoundsProp, out boundsSize);
            }

            var comps = new List<string>();
            foreach (var c in go.GetComponents<Component>())
            {
                if (c == null || c is Transform) continue;
                string typeName = c.GetType().Name;
                if (!comps.Contains(typeName)) comps.Add(typeName);
            }

            string tilemapJson = tilemapComp != null ? SerializeTilemapPayload(tilemapComp) : null;

            var sb = new StringBuilder(512);
            sb.Append("    { ");
            sb.Append($"\\"id\\": \\"{Escape(id)}\\", ");
            sb.Append($"\\"label\\": \\"{Escape(go.name)}\\", ");
            sb.Append($"\\"kind\\": \\"{Escape(kind)}\\", ");
            sb.Append($"\\"shape\\": \\"{Escape(shape)}\\", ");
            sb.Append($"\\"color\\": \\"{Escape(color)}\\", ");
            sb.Append($"\\"hierarchyPath\\": \\"{Escape(hierarchyPath)}\\", ");
            if (!string.IsNullOrEmpty(prefabPath))
            {
                sb.Append($"\\"prefabPath\\": \\"{Escape(prefabPath.Replace("\\\\", "/"))}\\", ");
            }
            if (!string.IsNullOrEmpty(assetRel))
            {
                sb.Append($"\\"asset\\": \\"{Escape(assetRel)}\\", ");
            }
            if (spriteRect != null && spriteRect.Length == 4)
            {
                sb.Append($"\\"spriteRect\\": [{spriteRect[0]}, {spriteRect[1]}, {spriteRect[2]}, {spriteRect[3]}], ");
            }
            if (texSize != null && texSize.Length == 2)
            {
                sb.Append($"\\"textureSize\\": [{texSize[0]}, {texSize[1]}], ");
            }
            if (spriteRenderer != null)
            {
                if (spriteRenderer.flipX) sb.Append("\\"flipX\\": true, ");
                if (spriteRenderer.flipY) sb.Append("\\"flipY\\": true, ");
                if (spriteRenderer.drawMode != SpriteDrawMode.Simple) sb.Append("\\"tiled\\": true, ");
            }
            if (renderer != null && renderer.sortingOrder != 0)
            {
                sb.Append($"\\"sortingOrder\\": {renderer.sortingOrder}, ");
            }
            sb.Append($"\\"tag\\": \\"{Escape(go.tag)}\\", ");
            sb.Append($"\\"layer\\": \\"{Escape(LayerMask.LayerToName(go.layer))}\\", ");
            sb.Append($"\\"position\\": [{Fmt(pos.x)}, {Fmt(pos.y)}, {Fmt(pos.z)}], ");
            sb.Append($"\\"rotation\\": [{Fmt(rot.x, "F1")}, {Fmt(rot.y, "F1")}, {Fmt(rot.z, "F1")}], ");
            sb.Append($"\\"scale\\": [{Fmt(scl.x)}, {Fmt(scl.y)}, {Fmt(scl.z)}]");
            if (boundsSize.sqrMagnitude > 0.0001f && (string.IsNullOrEmpty(assetRel) || spriteRenderer != null))
            {
                float lx = Mathf.Max(0.15f, boundsSize.x / Mathf.Max(0.001f, Mathf.Abs(scl.x)));
                float ly = Mathf.Max(0.15f, boundsSize.y / Mathf.Max(0.001f, Mathf.Abs(scl.y)));
                float lz = Mathf.Max(0.15f, boundsSize.z / Mathf.Max(0.001f, Mathf.Abs(scl.z)));
                sb.Append($", \\"size\\": [{Fmt(lx)}, {Fmt(ly)}, {Fmt(lz)}]");
            }
            if (cam != null)
            {
                if (cam.orthographic)
                {
                    float aspect = (cam.aspect > 0.1f && cam.aspect < 10f) ? cam.aspect : 1.7778f;
                    sb.Append($", \\"orthographic\\": true, \\"orthographicSize\\": {Fmt(cam.orthographicSize)}, \\"aspect\\": {Fmt(aspect, "F4")}");
                }
                else
                {
                    sb.Append($", \\"fov\\": {Fmt(cam.fieldOfView, "F1")}");
                }
            }
            if (lightComp != null)
            {
                sb.Append($", \\"lightIntensity\\": {Fmt(lightComp.intensity)}");
            }
            if (!string.IsNullOrEmpty(tilemapJson))
            {
                sb.Append($", \\"tilemap\\": {tilemapJson}");
            }
            if (comps.Count > 0)
            {
                sb.Append(", \\"components\\": [");
                for (int i = 0; i < comps.Count; i++)
                {
                    if (i > 0) sb.Append(", ");
                    sb.Append($"\\"{Escape(comps[i])}\\"");
                }
                sb.Append("]");
            }
            sb.Append(" }");
            return sb.ToString();
        }

        private static string SerializeTilemapPayload(Component tilemapComp)
        {
            if (tilemapComp == null || TilemapCellBoundsProp == null || (TilemapGetSpriteMethod == null && TilemapGetTileMethod == null)) return null;
            try
            {
                if (TilemapCompressBoundsMethod != null)
                {
                    TilemapCompressBoundsMethod.Invoke(tilemapComp, null);
                }
                var cellBounds = (BoundsInt)TilemapCellBoundsProp.GetValue(tilemapComp);
                Vector3 cellSize = Vector3.one;
                if (TilemapLayoutGridProp != null)
                {
                    var gridObj = TilemapLayoutGridProp.GetValue(tilemapComp);
                    if (gridObj != null)
                    {
                        var csProp = gridObj.GetType().GetProperty("cellSize");
                        if (csProp != null) cellSize = (Vector3)csProp.GetValue(gridObj);
                    }
                }
                float csX = Mathf.Max(0.05f, Mathf.Abs(cellSize.x));
                float csY = Mathf.Max(0.05f, Mathf.Abs(cellSize.y));

                var paletteIndexByKey = new Dictionary<string, int>(StringComparer.Ordinal);
                var paletteEntries = new List<string>(32);
                var cells = new List<string>(256);
                int minX = int.MaxValue, minY = int.MaxValue, maxX = int.MinValue, maxY = int.MinValue;
                const int MaxExportCells = 4096;

                for (int y = cellBounds.yMin; y < cellBounds.yMax && cells.Count < MaxExportCells; y++)
                {
                    for (int x = cellBounds.xMin; x < cellBounds.xMax && cells.Count < MaxExportCells; x++)
                    {
                        var posArg = new object[] { new Vector3Int(x, y, 0) };
                        Sprite sp = TilemapGetSpriteMethod != null ? TilemapGetSpriteMethod.Invoke(tilemapComp, posArg) as Sprite : null;
                        UnityEngine.Object tileObj = null;
                        if (sp == null && TilemapGetTileMethod != null)
                        {
                            tileObj = TilemapGetTileMethod.Invoke(tilemapComp, posArg) as UnityEngine.Object;
                            if (tileObj != null)
                            {
                                var spProp = tileObj.GetType().GetProperty("sprite");
                                if (spProp != null) sp = spProp.GetValue(tileObj) as Sprite;
                            }
                        }
                        if (sp == null && tileObj == null) continue;

                        string assetRel = null;
                        int[] tileRect = null;
                        int[] tileTexSize = null;
                        if (sp != null) assetRel = ResolveSpriteAssetRel(sp, out tileRect, out tileTexSize);
                        string rectKey = tileRect != null ? $"{tileRect[0]},{tileRect[1]},{tileRect[2]},{tileRect[3]}" : "";
                        string palKey = $"{assetRel ?? (sp != null ? sp.name : tileObj.name)}|{rectKey}";
                        if (!paletteIndexByKey.TryGetValue(palKey, out int palIdx))
                        {
                            palIdx = paletteEntries.Count;
                            paletteIndexByKey[palKey] = palIdx;
                            var pe = new StringBuilder(128);
                            pe.Append("{ ");
                            bool first = true;
                            if (!string.IsNullOrEmpty(assetRel))
                            {
                                pe.Append($"\\"asset\\": \\"{Escape(assetRel)}\\"");
                                first = false;
                            }
                            if (tileRect != null && tileRect.Length == 4)
                            {
                                if (!first) pe.Append(", ");
                                pe.Append($"\\"rect\\": [{tileRect[0]}, {tileRect[1]}, {tileRect[2]}, {tileRect[3]}]");
                                first = false;
                            }
                            if (tileTexSize != null && tileTexSize.Length == 2)
                            {
                                if (!first) pe.Append(", ");
                                pe.Append($"\\"texSize\\": [{tileTexSize[0]}, {tileTexSize[1]}]");
                                first = false;
                            }
                            if (first) pe.Append("\\"color\\": \\"#64748b\\"");
                            pe.Append(" }");
                            paletteEntries.Add(pe.ToString());
                        }

                        if (x < minX) minX = x;
                        if (y < minY) minY = y;
                        if (x > maxX) maxX = x;
                        if (y > maxY) maxY = y;
                        cells.Add($"[{x},{y},{palIdx}]");
                    }
                }

                if (cells.Count == 0) return null;
                int cols = Math.Max(1, maxX - minX + 1);
                int rows = Math.Max(1, maxY - minY + 1);
                var sb = new StringBuilder(cells.Count * 12 + paletteEntries.Count * 96);
                sb.Append("{ ");
                sb.Append($"\\"cellSize\\": [{Fmt(csX)}, {Fmt(csY)}], ");
                sb.Append($"\\"origin\\": [{minX}, {minY}], ");
                sb.Append($"\\"cols\\": {cols}, \\"rows\\": {rows}, ");
                sb.Append($"\\"palette\\": [{string.Join(", ", paletteEntries)}], ");
                sb.Append($"\\"cells\\": [{string.Join(",", cells)}]");
                sb.Append(" }");
                return sb.ToString();
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[MiseMaker] Tilemap export skipped: {ex.Message}");
                return null;
            }
        }

        private static string ResolveSpriteAssetRel(Sprite sp, out int[] spriteRect, out int[] texSize)
        {
            spriteRect = null;
            texSize = null;
            if (sp == null || sp.texture == null) return null;
            Texture2D tex = sp.texture;
            string assetPath = AssetDatabase.GetAssetPath(tex);
            if (string.IsNullOrEmpty(assetPath)) return null;
            string norm = assetPath.Replace("\\\\", "/");
            if (!norm.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase)) return null;
            string ext = Path.GetExtension(norm).ToLowerInvariant();
            if (ext != ".png" && ext != ".jpg" && ext != ".jpeg" && ext != ".webp" && ext != ".gif" && ext != ".svg") return null;

            Rect r = sp.textureRect;
            if (tex.width > 0 && tex.height > 0 && (r.width < tex.width - 0.5f || r.height < tex.height - 0.5f))
            {
                int rx = Mathf.Clamp(Mathf.RoundToInt(r.x), 0, tex.width);
                int rw = Mathf.Clamp(Mathf.RoundToInt(r.width), 1, tex.width);
                int rh = Mathf.Clamp(Mathf.RoundToInt(r.height), 1, tex.height);
                int topY = Mathf.Clamp(Mathf.RoundToInt(tex.height - r.y - r.height), 0, Math.Max(0, tex.height - rh));
                spriteRect = new[] { rx, topY, rw, rh };
                texSize = new[] { tex.width, tex.height };
            }
            return norm.Substring("Assets/".Length);
        }

        private static string ResolveModelAssetRel(MeshFilter mf, Renderer renderer, string sceneFileStem, string objectId)
        {
            Mesh mesh = mf != null ? mf.sharedMesh : (renderer is SkinnedMeshRenderer smr ? smr.sharedMesh : null);
            if (mesh == null) return null;
            string assetPath = AssetDatabase.GetAssetPath(mesh);
            if (!string.IsNullOrEmpty(assetPath))
            {
                string norm = assetPath.Replace("\\\\", "/");
                if (norm.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase))
                {
                    string ext = Path.GetExtension(norm).ToLowerInvariant();
                    if (ext == ".glb" || ext == ".gltf" || ext == ".fbx" || ext == ".obj")
                    {
                        return norm.Substring("Assets/".Length);
                    }
                    // Saved Unity .asset procedural/ProBuilder meshes fall through to OBJ cache export
                    if (ext != ".asset") return null;
                }
                else
                {
                    // Skip Unity built-in primitives (Library/unity default resources, etc.)
                    return null;
                }
            }

            return ExportProceduralMeshObj(mesh, renderer, sceneFileStem, objectId);
        }

        /// <summary>
        /// Exports a procedural or in-memory Unity Mesh (splines, ProBuilder, generated terrain/tracks)
        /// into Assets/StreamingAssets/Scenes/_meshes/<scene>_<id>.obj + .mtl (and tiny readable procedural
        /// Texture2D maps <= 256px) so Mise Maker's World & Scene 3D viewer renders it faithfully.
        /// Uses standard left-handed -> right-handed OBJ conversion (X -> -X, reversed triangle winding),
        /// matching Scene3DView's left-handed Unity coordinate transform.
        /// </summary>
        public static string ExportProceduralMeshObj(Mesh mesh, Renderer renderer, string sceneFileStem, string objectId)
        {
            if (mesh == null || !mesh.isReadable || mesh.vertexCount < 3 || mesh.subMeshCount < 1) return null;

            int totalTris = 0;
            for (int s = 0; s < mesh.subMeshCount; s++)
            {
                totalTris += (int)(mesh.GetIndexCount(s) / 3);
            }
            if (totalTris < 1 || totalTris > MaxProceduralMeshTriangles) return null;

            string stem = $"{SanitizeFileName(sceneFileStem)}_{SanitizeFileName(objectId)}";
            Directory.CreateDirectory(MeshCacheFolder);
            string objPath = Path.Combine(MeshCacheFolder, $"{stem}.obj");
            string mtlPath = Path.Combine(MeshCacheFolder, $"{stem}.mtl");

            Material[] sharedMats = renderer != null ? renderer.sharedMaterials : null;
            var mtlSb = new StringBuilder(512);
            mtlSb.AppendLine($"# Auto-exported procedural mesh mirror by MiseSceneSync ({stem})");

            for (int s = 0; s < mesh.subMeshCount; s++)
            {
                string matName = $"mat_{s}";
                Material mat = sharedMats != null && s < sharedMats.Length ? sharedMats[s] : null;
                Color col = new Color(0.55f, 0.58f, 0.64f, 1f);
                if (mat != null && mat.HasProperty("_Color"))
                {
                    col = mat.color;
                }
                mtlSb.AppendLine($"newmtl {matName}");
                mtlSb.AppendLine($"Kd {Fmt(col.r, "F4")} {Fmt(col.g, "F4")} {Fmt(col.b, "F4")}");
                mtlSb.AppendLine("Ks 0.08 0.08 0.08");
                mtlSb.AppendLine("Ns 24");
                mtlSb.AppendLine("d 1.0");

                if (mat != null && mat.mainTexture is Texture2D tex && tex.isReadable && tex.width <= 256 && tex.height <= 256 && EncodeToPngMethod != null)
                {
                    try
                    {
                        byte[] png = EncodeToPngMethod.Invoke(null, new object[] { tex }) as byte[];
                        if (png != null && png.Length > 0)
                        {
                            string texFile = $"{stem}_m{s}.png";
                            File.WriteAllBytes(Path.Combine(MeshCacheFolder, texFile), png);
                            mtlSb.AppendLine($"map_Kd {texFile}");
                        }
                    }
                    catch { }
                }
                mtlSb.AppendLine();
            }
            File.WriteAllText(mtlPath, mtlSb.ToString(), new UTF8Encoding(false));

            var verts = mesh.vertices;
            var norms = mesh.normals;
            var uvs = mesh.uv;
            bool hasNorms = norms != null && norms.Length == verts.Length;
            bool hasUvs = uvs != null && uvs.Length == verts.Length;

            var objSb = new StringBuilder(verts.Length * 48);
            objSb.AppendLine($"# Auto-exported procedural mesh mirror by MiseSceneSync ({stem})");
            objSb.AppendLine($"mtllib {stem}.mtl");
            objSb.AppendLine($"o {stem}");

            for (int i = 0; i < verts.Length; i++)
            {
                Vector3 v = verts[i];
                objSb.AppendLine($"v {Fmt(-v.x, "F4")} {Fmt(v.y, "F4")} {Fmt(v.z, "F4")}");
            }
            if (hasUvs)
            {
                for (int i = 0; i < uvs.Length; i++)
                {
                    Vector2 uv = uvs[i];
                    objSb.AppendLine($"vt {Fmt(uv.x, "F4")} {Fmt(uv.y, "F4")}");
                }
            }
            if (hasNorms)
            {
                for (int i = 0; i < norms.Length; i++)
                {
                    Vector3 n = norms[i];
                    objSb.AppendLine($"vn {Fmt(-n.x, "F4")} {Fmt(n.y, "F4")} {Fmt(n.z, "F4")}");
                }
            }

            for (int s = 0; s < mesh.subMeshCount; s++)
            {
                int[] tris = mesh.GetTriangles(s);
                if (tris == null || tris.Length < 3) continue;
                objSb.AppendLine($"g {stem}_sub{s}");
                objSb.AppendLine($"usemtl mat_{s}");
                for (int t = 0; t + 2 < tris.Length; t += 3)
                {
                    // Reverse winding (a, c, b) to match the X-negation handedness flip
                    int a = tris[t] + 1;
                    int b = tris[t + 2] + 1;
                    int c = tris[t + 1] + 1;
                    if (hasUvs && hasNorms)
                    {
                        objSb.AppendLine($"f {a}/{a}/{a} {b}/{b}/{b} {c}/{c}/{c}");
                    }
                    else if (hasNorms)
                    {
                        objSb.AppendLine($"f {a}//{a} {b}//{b} {c}//{c}");
                    }
                    else if (hasUvs)
                    {
                        objSb.AppendLine($"f {a}/{a} {b}/{b} {c}/{c}");
                    }
                    else
                    {
                        objSb.AppendLine($"f {a} {b} {c}");
                    }
                }
            }

            File.WriteAllText(objPath, objSb.ToString(), new UTF8Encoding(false));
            string relBase = MeshCacheFolder.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase)
                ? MeshCacheFolder.Substring("Assets/".Length)
                : MeshCacheFolder;
            return $"{relBase}/{stem}.obj";
        }

        private static string InferKind(GameObject go, Camera cam, Light lightComp, bool isTilemap, bool isTrigger)
        {
            if (cam != null || HasTag(go, "MainCamera")) return "camera";
            if (lightComp != null) return "light";
            if (isTilemap) return "tilemap";
            if (HasTag(go, "Player")) return "player";
            if (HasTag(go, "Enemy")) return "enemy";
            string lower = go.name.ToLowerInvariant();
            if (lower.Contains("player") || lower.Contains("spawn")) return "player";
            if (lower.Contains("rival") || lower.Contains("enemy") || lower.Contains("sentry") || lower.Contains("slime") || lower.Contains("flyer") || lower.Contains("boss")) return "enemy";
            if (lower.Contains("boost") || lower.Contains("pickup") || lower.Contains("coin") || lower.Contains("gem") || lower.Contains("star")) return "pickup";
            if (isTrigger || lower.Contains("trigger") || lower.Contains("checkpoint") || lower.Contains("hazard") || lower.Contains("killzone") || lower.Contains("goal")) return "trigger";
            if (lower.Contains("gantry") || lower.Contains("stand") || lower.Contains("wall") || lower.Contains("road") || lower.Contains("track") || lower.Contains("garage") || lower.Contains("tower") || lower.Contains("platform") || lower.Contains("ground")) return "architecture";
            return "prop";
        }

        private static string InferShape(GameObject go, Camera cam, Light lightComp, string kind)
        {
            if (cam != null) return "camera";
            if (lightComp != null) return "light";
            if (kind == "player") return "spawn";
            if (kind == "enemy") return "capsule";
            if (kind == "trigger") return "marker";
            string lower = go.name.ToLowerInvariant();
            if (lower.Contains("pylon") || lower.Contains("cone") || lower.Contains("tree") || lower.Contains("column")) return "cylinder";
            if (lower.Contains("checkpoint") || lower.Contains("trigger")) return "marker";
            return "box";
        }

        private static string InferColor(string kind, Light lightComp, SpriteRenderer spriteRenderer)
        {
            if (lightComp != null)
            {
                return "#" + ColorUtility.ToHtmlStringRGB(lightComp.color);
            }
            if (spriteRenderer != null && spriteRenderer.sprite == null)
            {
                return "#" + ColorUtility.ToHtmlStringRGB(spriteRenderer.color);
            }
            switch (kind)
            {
                case "camera": return "#4ecdc4";
                case "player": return "#52c47d";
                case "enemy": return "#e63946";
                case "pickup": return "#f4c430";
                case "trigger": return "#f4c430";
                case "tilemap": return "#64748b";
                case "architecture": return "#7c8aa3";
                default: return "#948e84";
            }
        }

        private static string GetHierarchyPath(Transform tr)
        {
            var parts = new Stack<string>();
            var cur = tr;
            while (cur != null)
            {
                parts.Push(cur.name);
                cur = cur.parent;
            }
            return string.Join("/", parts);
        }

        private static string SanitizeId(string raw)
        {
            var sb = new StringBuilder(raw.Length);
            foreach (char c in raw)
            {
                sb.Append(char.IsLetterOrDigit(c) ? char.ToLowerInvariant(c) : '_');
            }
            string s = sb.ToString().Trim('_');
            return string.IsNullOrEmpty(s) ? "object" : s;
        }

        private static string SanitizeFileName(string raw)
        {
            var sb = new StringBuilder(raw.Length);
            foreach (char c in raw)
            {
                sb.Append((char.IsLetterOrDigit(c) || c == '_' || c == '-') ? c : '_');
            }
            string s = sb.ToString().Trim('_');
            return string.IsNullOrEmpty(s) ? "Scene" : s;
        }

        private static string Fmt(float v, string fmt = "F2")
        {
            return float.IsNaN(v) || float.IsInfinity(v)
                ? "0"
                : v.ToString(fmt, CultureInfo.InvariantCulture);
        }

        private static string Escape(string s)
        {
            if (string.IsNullOrEmpty(s)) return string.Empty;
            var sb = new StringBuilder(s.Length + 8);
            foreach (char c in s)
            {
                switch (c)
                {
                    case '\\\\': sb.Append("\\\\\\\\"); break;
                    case '"': sb.Append("\\\\\\""); break;
                    case '\\n': sb.Append("\\\\n"); break;
                    case '\\r': sb.Append("\\\\r"); break;
                    case '\\t': sb.Append("\\\\t"); break;
                    default:
                        if (c < 0x20) sb.Append($"\\\\u{(int)c:x4}");
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }
    }
}
#endif
`;
}

export function buildMiseLogStreamCs(projectSlug: string, apiPort = 4174): string {
  const safeSlug = escapeCSharpString(projectSlug || 'unity-game');
  return `#if UNITY_EDITOR
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using UnityEditor;
using UnityEditor.Compilation;
using UnityEngine;

namespace MiseMaker.Editor
{
    /// <summary>
    /// Streams Unity Editor, Play Mode, and C# Compiler logs live to Mise Maker Studio's Logs drawer
    /// and MCP game_control(action="logs", stream="unity").
    /// Zero GameObject setup required — runs automatically via [InitializeOnLoad] and flushes batches
    /// off the main thread so Editor performance is unaffected (silently no-ops when Studio is offline).
    /// </summary>
    [InitializeOnLoad]
    public static class MiseLogStream
    {
        private const string SidecarUrl = "http://127.0.0.1:${apiPort}/api/game/logs/ingest";
        private const string ProjectSlug = "${safeSlug}";
        private const string PrefEnabledKey = "MiseMaker.LogStream.Enabled";
        private const string PrefInfoKey = "MiseMaker.LogStream.IncludeInfo";
        private const string MenuEnabledPath = "Mise Maker/Stream Logs to Studio";
        private const string MenuInfoPath = "Mise Maker/Stream Info Logs";

        private sealed class PendingLog
        {
            public string Level;
            public string Source;
            public string Message;
            public string Stack;
        }

        private static readonly ConcurrentQueue<PendingLog> Queue = new ConcurrentQueue<PendingLog>();
        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(1500) };

        private static volatile bool _enabled = true;
        private static volatile bool _includeInfo = true;
        private static volatile bool _isPlaying = false;
        private static int _flushInFlight = 0;
        private static double _lastFlushTime = 0d;

        static MiseLogStream()
        {
            _enabled = EditorPrefs.GetBool(PrefEnabledKey, true);
            _includeInfo = EditorPrefs.GetBool(PrefInfoKey, true);
            _isPlaying = EditorApplication.isPlayingOrWillChangePlaymode;

            Application.logMessageReceivedThreaded -= OnLogMessageThreaded;
            Application.logMessageReceivedThreaded += OnLogMessageThreaded;
            CompilationPipeline.assemblyCompilationFinished -= OnAssemblyCompilationFinished;
            CompilationPipeline.assemblyCompilationFinished += OnAssemblyCompilationFinished;
            EditorApplication.playModeStateChanged -= OnPlayModeStateChanged;
            EditorApplication.playModeStateChanged += OnPlayModeStateChanged;
            EditorApplication.update -= OnEditorUpdate;
            EditorApplication.update += OnEditorUpdate;
        }

        [MenuItem(MenuEnabledPath)]
        private static void ToggleEnabled()
        {
            _enabled = !_enabled;
            EditorPrefs.SetBool(PrefEnabledKey, _enabled);
            Menu.SetChecked(MenuEnabledPath, _enabled);
        }

        [MenuItem(MenuEnabledPath, true)]
        private static bool ToggleEnabledValidate()
        {
            Menu.SetChecked(MenuEnabledPath, _enabled);
            return true;
        }

        [MenuItem(MenuInfoPath)]
        private static void ToggleIncludeInfo()
        {
            _includeInfo = !_includeInfo;
            EditorPrefs.SetBool(PrefInfoKey, _includeInfo);
            Menu.SetChecked(MenuInfoPath, _includeInfo);
        }

        [MenuItem(MenuInfoPath, true)]
        private static bool ToggleIncludeInfoValidate()
        {
            Menu.SetChecked(MenuInfoPath, _includeInfo);
            return true;
        }

        private static void OnPlayModeStateChanged(PlayModeStateChange state)
        {
            _isPlaying = state == PlayModeStateChange.EnteredPlayMode || state == PlayModeStateChange.ExitingEditMode;
        }

        private static void OnLogMessageThreaded(string condition, string stackTrace, LogType type)
        {
            if (!_enabled || string.IsNullOrWhiteSpace(condition)) return;
            string level;
            if (type == LogType.Error || type == LogType.Exception || type == LogType.Assert) level = "error";
            else if (type == LogType.Warning) level = "warn";
            else if (_includeInfo) level = "info";
            else return;

            if (Queue.Count >= 200) return;
            Queue.Enqueue(new PendingLog
            {
                Level = level,
                Source = _isPlaying ? "unity-play" : "unity-editor",
                Message = condition,
                Stack = level == "info" ? string.Empty : (stackTrace ?? string.Empty),
            });
        }

        private static void OnAssemblyCompilationFinished(string assemblyPath, CompilerMessage[] messages)
        {
            if (!_enabled || messages == null || messages.Length == 0) return;
            foreach (var msg in messages)
            {
                if (string.IsNullOrWhiteSpace(msg.message)) continue;
                string level = msg.type == CompilerMessageType.Error ? "error" : "warn";
                string loc = !string.IsNullOrEmpty(msg.file) ? $"{msg.file}({msg.line},{msg.column}): " : string.Empty;
                if (Queue.Count >= 200) break;
                Queue.Enqueue(new PendingLog
                {
                    Level = level,
                    Source = "unity-compiler",
                    Message = loc + msg.message,
                    Stack = string.Empty,
                });
            }
        }

        private static void OnEditorUpdate()
        {
            _isPlaying = EditorApplication.isPlayingOrWillChangePlaymode;
            if (!_enabled || Queue.IsEmpty) return;
            double now = EditorApplication.timeSinceStartup;
            if (now - _lastFlushTime < 0.35d) return;
            if (Interlocked.CompareExchange(ref _flushInFlight, 1, 0) != 0) return;
            _lastFlushTime = now;

            var drained = new List<PendingLog>(64);
            while (drained.Count < 100 && Queue.TryDequeue(out var item))
            {
                drained.Add(item);
            }
            if (drained.Count == 0)
            {
                Interlocked.Exchange(ref _flushInFlight, 0);
                return;
            }

            string payload = BuildBatchJson(drained);
            Task.Run(async () =>
            {
                try
                {
                    using var req = new HttpRequestMessage(HttpMethod.Post, SidecarUrl);
                    req.Headers.TryAddWithoutValidation("X-Mise-Project", ProjectSlug);
                    req.Content = new StringContent(payload, Encoding.UTF8, "application/json");
                    using var resp = await Http.SendAsync(req).ConfigureAwait(false);
                }
                catch
                {
                    // Silently ignore when Mise Maker Studio sidecar is offline
                }
                finally
                {
                    Interlocked.Exchange(ref _flushInFlight, 0);
                }
            });
        }

        private static string BuildBatchJson(List<PendingLog> items)
        {
            // Collapse consecutive identical messages within the batch before sending
            var collapsed = new List<(PendingLog item, int count)>(items.Count);
            foreach (var it in items)
            {
                if (collapsed.Count > 0)
                {
                    var prev = collapsed[collapsed.Count - 1];
                    if (prev.item.Level == it.Level &&
                        prev.item.Source == it.Source &&
                        prev.item.Message == it.Message &&
                        prev.item.Stack == it.Stack)
                    {
                        collapsed[collapsed.Count - 1] = (prev.item, prev.count + 1);
                        continue;
                    }
                }
                collapsed.Add((it, 1));
            }

            var sb = new StringBuilder(collapsed.Count * 220 + 64);
            sb.Append("{\\"project\\":\\"").Append(Escape(ProjectSlug)).Append("\\",\\"entries\\":[");
            for (int i = 0; i < collapsed.Count; i++)
            {
                if (i > 0) sb.Append(',');
                var (it, count) = collapsed[i];
                sb.Append("{\\"stream\\":\\"unity\\",\\"level\\":\\"").Append(it.Level)
                  .Append("\\",\\"source\\":\\"").Append(Escape(it.Source))
                  .Append("\\",\\"message\\":\\"").Append(Escape(it.Message));
                if (!string.IsNullOrEmpty(it.Stack))
                {
                    sb.Append("\\",\\"stack\\":\\"").Append(Escape(it.Stack));
                }
                sb.Append("\\"");
                if (count > 1) sb.Append(",\\"count\\":").Append(count);
                sb.Append('}');
            }
            sb.Append("]}");
            return sb.ToString();
        }

        private static string Escape(string s)
        {
            if (string.IsNullOrEmpty(s)) return string.Empty;
            var sb = new StringBuilder(s.Length + 8);
            foreach (char c in s)
            {
                switch (c)
                {
                    case '\\\\': sb.Append("\\\\\\\\"); break;
                    case '"': sb.Append("\\\\\\""); break;
                    case '\\n': sb.Append("\\\\n"); break;
                    case '\\r': sb.Append("\\\\r"); break;
                    case '\\t': sb.Append("\\\\t"); break;
                    default:
                        if (c < 0x20) sb.Append($"\\\\u{(int)c:x4}");
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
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
    sceneSync?: boolean;
    logStream?: boolean;
    overwrite?: boolean;
  }
): { ok: true; created: string[]; skipped: string[] } {
  const created: string[] = [];
  const skipped: string[] = [];
  const wantBridge = opts.bridge !== false;
  const wantTuning = Boolean(opts.tuningSync);
  const wantScene = Boolean(opts.sceneSync);
  const wantLogStream = opts.logStream ?? wantBridge;
  const overwrite = Boolean(opts.overwrite);

  const writeScript = (rel: string, content: string) => {
    const abs = resolveContainedPath(gameDir, rel, {
      label: `Unity scaffold script (${rel})`,
      allowRoot: false,
      rejectSymlinkLeaf: true,
    });
    if (fs.existsSync(abs) && !overwrite) {
      skipped.push(rel);
      return;
    }
    writeFileAtomic(abs, content);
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
  if (wantScene) {
    writeScript(
      'Assets/MiseMaker/Editor/MiseSceneSync.cs',
      buildMiseSceneSyncCs(opts.dataDir || 'Assets/StreamingAssets')
    );
  }
  if (wantLogStream) {
    writeScript(
      'Assets/MiseMaker/Editor/MiseLogStream.cs',
      buildMiseLogStreamCs(opts.projectSlug, opts.apiPort ?? 4174)
    );
  }

  return { ok: true, created, skipped };
}

export function scaffoldUnityScriptsForContext(
  ctx: ResolvedStudioContext,
  opts: { bridge?: boolean; tuningSync?: boolean; sceneSync?: boolean; logStream?: boolean; overwrite?: boolean } = {}
): { ok: true; created: string[]; skipped: string[] } {
  return scaffoldUnityScripts(ctx.gameDir, {
    projectSlug: ctx.config.project,
    dataDir: ctx.config.dataDir,
    apiPort: ctx.apiPort,
    ...opts,
  });
}
