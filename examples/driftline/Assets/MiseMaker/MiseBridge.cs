#if UNITY_EDITOR || DEVELOPMENT_BUILD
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
    /// - Backslash (\): hitch-free async playtest capture + 3D metadata -> /api/captures/ingest-media
    /// - F10: pause (Time.timeScale = 0) + capture
    /// - Heartbeat (1.2s): live Unity Editor status & remote Snap Now -> /api/game/live-state
    /// - Console errors: forwards Unity Error/Exception logs -> /api/game/logs/ingest
    /// - Frame timings (1.0s): streams unscaled frame times -> /api/perf/ingest
    /// </summary>
    public sealed class MiseBridge : MonoBehaviour
    {
        [Header("Mise Maker Sidecar")]
        public string sidecarUrl = "http://127.0.0.1:4174";
        public string projectSlug = "driftline";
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

        private void Awake()
        {
            DontDestroyOnLoad(gameObject);
#if !UNITY_EDITOR
            Application.logMessageReceivedThreaded += HandleUnityLog;
#endif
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
                using var content = new System.Net.Http.StringContent("{\"disconnected\":true}", Encoding.UTF8, "application/json");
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

            string json = "{"
                + $"\"project\":\"{Escape(projectSlug)}\","
                + $"\"engine\":\"Unity {Escape(Application.unityVersion)}\","
                + $"\"level_id\":\"{Escape(sceneName)}\","
                + $"\"paused\":{(Time.timeScale == 0f ? "true" : "false")},"
                + "\"capabilities\":[\"snap_capture\"],"
                + $"\"camera\":{{\"position\":[{Fmt(cp.x)},{Fmt(cp.y)},{Fmt(cp.z)}],\"rotation\":[{Fmt(cr.x, "F1")},{Fmt(cr.y, "F1")},{Fmt(cr.z, "F1")}],\"fov\":{Fmt(fov, "F1")}}},"
                + $"\"player\":{{\"x\":{Fmt(pp.x)},\"y\":{Fmt(pp.z)},\"elevation\":{Fmt(pp.y)}}}"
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
                    int capIdx = resp.IndexOf("\"capture\":", StringComparison.Ordinal);
                    if (capIdx >= 0)
                    {
                        int snapIdx = resp.IndexOf("\"snapshot\":", capIdx, StringComparison.Ordinal);
                        string capSlice = snapIdx > capIdx ? resp.Substring(capIdx, snapIdx - capIdx) : resp.Substring(capIdx);
                        if (capSlice.Contains("\"includeUi\":false")) includeUi = false;
                        else if (capSlice.Contains("\"includeUi\":true")) includeUi = true;
                    }
                    int cmdIdx = resp.IndexOf("\"commands\":[", StringComparison.Ordinal);
                    string cmdSlice = cmdIdx >= 0 ? resp.Substring(cmdIdx) : string.Empty;
                    if (cmdSlice.Contains("mise/snap_capture"))
                    {
                        bool shouldPause = cmdSlice.Contains("\"pause\":true");
                        bool shouldIncludeUi = !cmdSlice.Contains("\"includeUi\":false");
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
                }
            }
            finally
            {
                _heartbeatInFlight = false;
            }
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
                + $"\"engine\":\"Unity {Escape(Application.unityVersion)}\","
                + $"\"source\":\"{(string.IsNullOrEmpty(prefix) ? "hotkey" : "studio")}\","
                + $"\"paused_on_capture\":{(pause ? "true" : "false")},"
                + $"\"scene\":\"{Escape(sceneName)}\","
                + $"\"level_id\":\"{Escape(sceneName)}\","
                + $"\"viewport\":{{\"width\":{capW},\"height\":{capH}}},"
                + $"\"camera\":{{\"position\":[{Fmt(cp.x)},{Fmt(cp.y)},{Fmt(cp.z)}],\"rotation\":[{Fmt(cr.x, "F1")},{Fmt(cr.y, "F1")},{Fmt(cr.z, "F1")}],\"fov\":{Fmt(fov, "F1")}}},"
                + $"\"player\":{{\"world_pos\":[{Fmt(pp.x)},{Fmt(pp.y)},{Fmt(pp.z)}]}},"
                + $"\"extra\":{{\"fps\":{Fmt(fps, "F0")},\"time_scale\":{Fmt(timeScale)},\"include_ui\":{(captureUi ? "true" : "false")}}}"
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
            sb.Append("{\"project\":\"").Append(Escape(projectSlug))
              .Append("\",\"engine\":\"Unity ").Append(Escape(Application.unityVersion))
              .Append("\",\"scene\":\"").Append(Escape(sceneName))
              .Append("\",\"frames\":[");
            for (int i = 0; i < _frameBatch.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append("{\"frame_ms\":").Append(Fmt(_frameBatch[i])).Append('}');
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

            string entryJson = "{\"stream\":\"unity\",\"level\":\"" + level + "\",\"source\":\"unity-play\","
                + $"\"message\":\"{Escape(condition)}\","
                + $"\"stack\":\"{Escape(stackTrace)}\""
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
            sb.Append("{\"project\":\"").Append(Escape(projectSlug)).Append("\",\"entries\":[");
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
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append($"\\u{(int)c:x4}");
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }
    }
}
#endif
