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

        [Header("Standalone Log Streaming")]
        [Tooltip("Forward Debug.Log info lines in standalone Development Builds (Editor logs are streamed by MiseLogStream.cs).")]
        public bool streamInfoLogs = false;

        private readonly List<float> _frameBatch = new List<float>(90);
        private float _perfFlushTimer;
        private float _heartbeatTimer = 1.2f;
        private bool _heartbeatInFlight;
        private bool _capturing;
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
        }

        private void OnApplicationQuit()
        {
            // Best-effort disconnect notification so Studio clears the Live badge promptly
            try
            {
                using var req = new UnityWebRequest($"{sidecarUrl}/api/game/live-state", "POST");
                byte[] body = Encoding.UTF8.GetBytes("{\"disconnected\":true}");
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
                    bool shouldPause = resp.Contains("\"pause\":true");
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
                + $"\"engine\":\"Unity {Escape(Application.unityVersion)}\","
                + $"\"source\":\"{(string.IsNullOrEmpty(prefix) ? "hotkey" : "studio")}\","
                + $"\"paused_on_capture\":{(pause ? "true" : "false")},"
                + $"\"scene\":\"{Escape(sceneName)}\","
                + $"\"level_id\":\"{Escape(sceneName)}\","
                + $"\"viewport\":{{\"width\":{encW},\"height\":{encH}}},"
                + $"\"camera\":{{\"position\":[{Fmt(cp.x)},{Fmt(cp.y)},{Fmt(cp.z)}],\"rotation\":[{Fmt(cr.x, "F1")},{Fmt(cr.y, "F1")},{Fmt(cr.z, "F1")}],\"fov\":{Fmt(fov, "F1")}}},"
                + $"\"player\":{{\"world_pos\":[{Fmt(pp.x)},{Fmt(pp.y)},{Fmt(pp.z)}]}},"
                + $"\"extra\":{{\"fps\":{Fmt(fps, "F0")},\"time_scale\":{Fmt(timeScale)}}}"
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
            return (s ?? string.Empty)
                .Replace("\\", "\\\\")
                .Replace("\"", "\\\"")
                .Replace("\n", "\\n")
                .Replace("\r", "");
        }
    }
}
#endif
