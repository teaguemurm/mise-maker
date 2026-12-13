# Mise Maker — Unity (C#) Integration Blueprint

This guide covers pairing an existing or new **Unity** project (Unity 2021 / 2022 / Unity 6+) with **Mise Maker** without disrupting Unity's Editor workflow, `.meta` GUIDs, or `ScriptableObject` architecture.

---

## 1. Non-Destructive Project Layout (`studio.config.json`)

Unity projects typically launch Play Mode directly inside the **Unity Editor** rather than from a shell command. Keep `commands.play` omitted (or point it at a standalone build if your team runs headless/player builds):

```json
{
  "project": "my-unity-game",
  "title": "My Unity Game",
  "genre": "3d-action-rpg",
  "assetsDir": "Assets",
  "dataDir": "Assets/StreamingAssets",
  "capturesDir": "docs/captures",
  "ledgerPath": "docs/review_ledger.json",
  "stagingDir": "Assets/_Staging",
  "dataFormat": "json",
  "tabs": ["assets", "tuning", "levels", "captures", "performance", "pipeline"]
}
```

- **Scoped `assetsDir`:** On large Unity repos, narrow `assetsDir` to `"Assets/Art"` or `"Assets/Content"` if you want the **Assets** tab focused on reviewable art/audio rather than third-party plugin folders.
- **Automatic Ignores:** Mise Maker's asset scanner automatically skips `Library/`, `Temp/`, `Logs/`, `UserSettings/`, `Builds/`, `Obj/`, and all `.meta` sidecar files.
- **3D Formats:** `.glb`/`.gltf` models get an interactive 3D orbit preview in the **Assets** tab; `.fbx` and `.obj` files are tracked cleanly for review notes, SHA-256 revision detection, and `CREDITS.md` provenance.

---

## 2. Critical Unity Agent Rules (GUID & `.meta` Safety)

1. **Never delete or orphan `.meta` files.** Every asset inside `Assets/` has a sibling `<file>.meta` storing Unity's GUID and import settings.
2. **Replace assets in place.** When revising a texture, audio clip, or mesh, overwrite the target file at its exact path so Unity preserves all prefab/scene GUID references *and* Mise Maker detects the SHA-256 change into `re-review`.
3. **Never modify `Library/`, `Temp/`, or `UserSettings/`.**
4. **Refresh the Editor cleanly:** After writing assets or JSON data from an agent, either focus the Unity Editor window or include the optional `MiseEditorSync.cs` helper below.

---

## 3. Tier 1 — Drop-In `MiseBridge.cs` (Zero External Dependencies)

Drop `Assets/MiseMaker/MiseBridge.cs` onto a persistent bootstrap `GameObject` (dev builds / `#if UNITY_EDITOR || DEVELOPMENT_BUILD`). It uses only built-in `UnityEngine` APIs (`ScreenCapture`, `UnityWebRequest`, `Application.logMessageReceived`):

- **`\` (Backslash):** Silent playtest screenshot + active scene, camera, and player coordinates → `POST http://127.0.0.1:4174/api/captures/ingest`
- **`F10`:** Pause (`Time.timeScale = 0`) + screenshot capture
- **Console Error Forwarding:** Streams Unity `Error` / `Exception` logs to Mise Maker's Game Output log drawer (`POST /api/game/browser-logs`) so your coding agent sees exceptions via MCP `game_control({ action: "logs" })`
- **Frame-Time Telemetry:** Batches unscaled frame timings every ~1s → `POST /api/perf/ingest` for live **Performance** monitoring

```csharp
#if UNITY_EDITOR || DEVELOPMENT_BUILD
using System;
using System.Collections;
using System.Collections.Generic;
using System.Text;
using UnityEngine;
using UnityEngine.Networking;
using UnityEngine.SceneManagement;

namespace MiseMaker
{
    public sealed class MiseBridge : MonoBehaviour
    {
        [Header("Mise Maker Sidecar")]
        public string sidecarUrl = "http://127.0.0.1:4174";
        public Transform playerTransform;
        public KeyCode silentCaptureKey = KeyCode.Backslash;
        public KeyCode pauseCaptureKey = KeyCode.F10;

        private readonly List<float> _frameBatch = new List<float>(90);
        private float _perfFlushTimer;

        private void Awake()
        {
            DontDestroyOnLoad(gameObject);
            Application.logMessageReceived += HandleUnityLog;
        }

        private void OnDestroy()
        {
            Application.logMessageReceived -= HandleUnityLog;
        }

        private void Update()
        {
            if (Input.GetKeyDown(silentCaptureKey))
            {
                StartCoroutine(CaptureAndUpload(pause: false));
            }
            else if (Input.GetKeyDown(pauseCaptureKey))
            {
                StartCoroutine(CaptureAndUpload(pause: true));
            }

            _frameBatch.Add(Time.unscaledDeltaTime * 1000f);
            _perfFlushTimer += Time.unscaledDeltaTime;
            if (_perfFlushTimer >= 1.0f && _frameBatch.Count > 0)
            {
                FlushPerfBatch();
                _perfFlushTimer = 0f;
            }
        }

        private IEnumerator CaptureAndUpload(bool pause)
        {
            if (pause) Time.timeScale = 0f;
            yield return new WaitForEndOfFrame();

            var tex = ScreenCapture.CaptureScreenshotAsTexture();
            var pngBytes = tex.EncodeToPNG();
            Destroy(tex);

            string pngBase64 = Convert.ToBase64String(pngBytes);
            string sceneName = SceneManager.GetActiveScene().name;
            var cam = Camera.main;
            Vector3 cp = cam != null ? cam.transform.position : Vector3.zero;
            Vector3 pp = playerTransform != null ? playerTransform.position : Vector3.zero;

            string json = "{"
                + $"\"namePrefix\":\"{Escape(sceneName)}\","
                + $"\"pngBase64\":\"data:image/png;base64,{pngBase64}\","
                + "\"meta\":{"
                + $"\"engine\":\"unity\",\"level_id\":\"{Escape(sceneName)}\","
                + $"\"camera\":{{\"x\":{cp.x:F2},\"y\":{cp.y:F2},\"z\":{cp.z:F2}}},"
                + $"\"player\":{{\"x\":{pp.x:F2},\"y\":{pp.y:F2},\"z\":{pp.z:F2}}}"
                + "}}";

            yield return PostJson($"{sidecarUrl}/api/captures/ingest", json);
        }

        private void FlushPerfBatch()
        {
            var sb = new StringBuilder(1024);
            string sceneName = SceneManager.GetActiveScene().name;
            sb.Append("{\"engine\":\"unity\",\"scene\":\"").Append(Escape(sceneName)).Append("\",\"frames\":[");
            for (int i = 0; i < _frameBatch.Count; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append("{\"frame_ms\":").Append(_frameBatch[i].ToString("F2")).Append('}');
            }
            sb.Append("]}");
            _frameBatch.Clear();
            StartCoroutine(PostJson($"{sidecarUrl}/api/perf/ingest", sb.ToString()));
        }

        private void HandleUnityLog(string condition, string stackTrace, LogType type)
        {
            if (type != LogType.Error && type != LogType.Exception && type != LogType.Assert) return;
            string json = "{\"entries\":[{\"level\":\"error\",\"source\":\"unity\","
                + $"\"message\":\"{Escape(condition)}\","
                + $"\"stack\":\"{Escape(stackTrace)}\"}}]}}";
            StartCoroutine(PostJson($"{sidecarUrl}/api/game/browser-logs", json));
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
```

*(If your project uses the new **Unity Input System** package instead of legacy `Input.GetKeyDown`, replace the two `Input.GetKeyDown` lines with `Keyboard.current.backslashKey.wasPressedThisFrame` and `Keyboard.current.f10Key.wasPressedThisFrame`.)*

---

## 4. Tier 2 — Tuning Data & Bespoke Custom Tabs for Unity

- **JSON / YAML Configs:** Place gameplay tuning tables (weapons, waves, loot, economy) under `Assets/StreamingAssets/` or `Assets/Data/` so the **Tuning** tab edits them live without recompiling C#.
- **ScriptableObjects:** Unity's `.asset` files are YAML (`Force Text` serialization). You can either mirror tunable stats to JSON in `Assets/StreamingAssets/` or build a bespoke **Custom Tab** in `.mise-maker/tabs/*.tsx` that reads/writes your JSON or `.asset` tuning data directly and links every record to `useCustomReview(...)`.
- **Optional Editor Refresh (`Assets/MiseMaker/Editor/MiseEditorSync.cs`):** Use `EditorApplication.update` or a menu item `Mise Maker / Refresh Assets` to call `AssetDatabase.Refresh()` after agent edits.

---

## 5. Verification Checklist Before Playtest Handoff

1. Call MCP `mise_status` and confirm the Unity repo path is active.
2. Verify **Assets** discovers your Unity art/audio files (with zero `.meta` or `Library/` noise).
3. Enter Play Mode in the Unity Editor, press `\`, and verify the screenshot + `.meta.json` lands in **Captures**.
4. Verify **Performance** receives live frame telemetry and **Tuning** / custom tabs load cleanly.
