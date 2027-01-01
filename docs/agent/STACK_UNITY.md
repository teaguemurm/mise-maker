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
  "engine": "unity",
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

- **`\` (Backslash):** Silent playtest screenshot (**including Unity Screen Space Overlay UI/HUD by default**, `includeUi = true`) + active scene, camera, and player coordinates → `POST http://127.0.0.1:4174/api/captures/ingest-media` (or `/api/captures/ingest`)
- **`F10`:** Pause (`Time.timeScale = 0`) + screenshot capture
- **Live Play Mode Heartbeat & Remote `Snap Now`:** Heartbeats `POST /api/game/live-state` every `1.2s` (`capabilities: ["snap_capture"]`) so Mise Maker's top bar shows **`● Unity Editor · Live`** and Studio's **Snap Now** / MCP `capture_snap` trigger Unity captures remotely (zero C# SSE boilerplate)
- **Console Error & Log Streaming:** `Assets/MiseMaker/Editor/MiseLogStream.cs` (`[InitializeOnLoad]`) streams Unity Editor, Play Mode, and C# compiler logs live to Mise Maker's **Logs** drawer (`stream="unity"`, with level filters & `(×N)` burst collapsing) and MCP `game_control({ action: "logs", stream: "unity" })` — zero GameObject setup required. `MiseBridge.cs` handles batched log forwarding in standalone Development Builds (`#if !UNITY_EDITOR`).
- **Frame-Time Telemetry:** Batches unscaled frame timings every ~1s → `POST /api/perf/ingest` for live **Performance** monitoring

*(Tip: You can scaffold this file automatically with one click from **Create New Game → Unity** or **Captures → Scaffold `MiseBridge.cs`**.)*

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
        [Tooltip("Include Unity Screen Space Overlay UI in screenshots by default.")]
        public bool includeUi = true;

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
            Vector3 cr = cam != null ? cam.transform.eulerAngles : Vector3.zero;
            float fov = cam != null ? cam.fieldOfView : 60f;
            Vector3 pp = playerTransform != null ? playerTransform.position : Vector3.zero;

            string json = "{"
                + $"\"namePrefix\":\"{Escape(sceneName)}\","
                + $"\"pngBase64\":\"data:image/png;base64,{pngBase64}\","
                + "\"meta\":{"
                + $"\"engine\":\"Unity {Escape(Application.unityVersion)}\","
                + $"\"source\":\"hotkey\","
                + $"\"paused_on_capture\":{(pause ? "true" : "false")},"
                + $"\"scene\":\"{Escape(sceneName)}\","
                + $"\"level_id\":\"{Escape(sceneName)}\","
                + $"\"viewport\":{{\"width\":{Screen.width},\"height\":{Screen.height}}},"
                + $"\"camera\":{{\"position\":[{cp.x:F2},{cp.y:F2},{cp.z:F2}],\"rotation\":[{cr.x:F1},{cr.y:F1},{cr.z:F1}],\"fov\":{fov:F1}}},"
                + $"\"player\":{{\"world_pos\":[{pp.x:F2},{pp.y:F2},{pp.z:F2}]}},"
                + $"\"extra\":{{\"fps\":{(1f / Mathf.Max(0.0001f, Time.unscaledDeltaTime)):F0},\"time_scale\":{Time.timeScale:F2}}}"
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

## 4. Tier 2 — Read-Only 2D & 3D World Mirror (`MiseSceneSync.cs`) & Two-Way Tuning (`MiseTuningSync.cs`)

### 1-Way Read-Only Unity World Mirror (`Assets/MiseMaker/Editor/MiseSceneSync.cs`)
Rather than parsing fragile `.unity` YAML outside Unity, `MiseSceneSync.cs` hooks `EditorSceneManager.sceneSaved` (plus **Mise Maker → Export Scene Snapshot**) and exports a lightweight JSON snapshot to `Assets/StreamingAssets/Scenes/<SceneName>.scene.json` with:
- `"readOnly": true`, `"engine": "unity"`, `"coordinateSystem": "left-handed"`, and `"sourceScene": "Assets/Scenes/..."` (plus `"dimension": "2d"`, `"yAxis": "up"`, and `"pixelsPerUnit": 64` for orthographic/sprite/tilemap 2D scenes).
- Per-object Unity `hierarchyPath`, `prefabPath`, `tag`, `layer`, `components`, world bounds, `.glb`/`.fbx`/`.obj` 3D models, `SpriteRenderer` textures/sliced `spriteRect`/`flipX`/`sortingOrder`, `Collider2D` triggers, orthographic camera bounds, and compact `Tilemap` layers. Uses reflection for optional `Physics`, `Physics2D`, and `Tilemap` modules so one script compiles cleanly in any Unity project.
- **World & Scene** opens Unity snapshots in a dedicated **Read-Only Unity Mirror** mode (hiding edit gizmos/save controls, displaying a clear read-only banner with `Open in Unity ↗`, and keeping Inspector coordinates and **Spatial Pins** in exact Unity-native coordinates so coding agents receive unambiguous GameObject paths and Unity coordinates via MCP `review_get_queue`).
- Scaffold `MiseSceneSync.cs` with one click from **World & Scene → Scaffold `MiseSceneSync.cs`** or `POST /api/unity/scaffold-bridge` (`{ "sceneSync": true }`).

### Two-Way ScriptableObject ↔ JSON Mirroring (`MiseTuningSync.cs`)

Most Unity studios store balance tables in `ScriptableObject` `.asset` files; rather than editing fragile Unity YAML directly, mirror chosen `ScriptableObject` assets two-way with clean JSON files under `Assets/StreamingAssets/Tuning/`:

1. **Export:** `EditorJsonUtility.ToJson(so, prettyPrint: true)` writes readable JSON into `Assets/StreamingAssets/Tuning/<AssetName>.json`.
2. **Edit in Mise Maker:** Open **Tuning**, tweak values or leave agent feedback, and press Save.
3. **Sync Back:** An `AssetPostprocessor` (or `Mise Maker / Sync Tuning JSON` menu item) detects changed JSON files, calls `EditorJsonUtility.FromJsonOverwrite(json, so)`, `EditorUtility.SetDirty(so)`, and `AssetDatabase.SaveAssets()`.

```csharp
#if UNITY_EDITOR
using System.IO;
using UnityEditor;
using UnityEngine;

namespace MiseMaker.Editor
{
    public sealed class MiseTuningSync : AssetPostprocessor
    {
        private const string MirrorFolder = "Assets/StreamingAssets/Tuning";
        private static bool _syncing;

        [MenuItem("Mise Maker/Export ScriptableObjects to JSON")]
        public static void ExportAll()
        {
            Directory.CreateDirectory(MirrorFolder);
            // Narrow this filter to your project's tunable ScriptableObject base type or folder:
            foreach (var guid in AssetDatabase.FindAssets("t:ScriptableObject", new[] { "Assets/Data" }))
            {
                var assetPath = AssetDatabase.GUIDToAssetPath(guid);
                var obj = AssetDatabase.LoadAssetAtPath<ScriptableObject>(assetPath);
                if (obj == null) continue;
                var jsonPath = Path.Combine(MirrorFolder, $"{obj.name}.json");
                File.WriteAllText(jsonPath, EditorJsonUtility.ToJson(obj, true) + "\n");
            }
            AssetDatabase.Refresh();
        }

        private static void OnPostprocessAllAssets(
            string[] importedAssets, string[] deletedAssets, string[] movedAssets, string[] movedFromAssetPaths)
        {
            if (_syncing) return;
            _syncing = true;
            try
            {
                foreach (var path in importedAssets)
                {
                    if (!path.StartsWith(MirrorFolder) || !path.EndsWith(".json")) continue;
                    var stem = Path.GetFileNameWithoutExtension(path);
                    var guids = AssetDatabase.FindAssets($"{stem} t:ScriptableObject", new[] { "Assets/Data" });
                    if (guids.Length == 0) continue;
                    var so = AssetDatabase.LoadAssetAtPath<ScriptableObject>(AssetDatabase.GUIDToAssetPath(guids[0]));
                    if (so == null) continue;
                    EditorJsonUtility.FromJsonOverwrite(File.ReadAllText(path), so);
                    EditorUtility.SetDirty(so);
                }
                AssetDatabase.SaveAssets();
            }
            finally { _syncing = false; }
        }
    }
}
#endif
```

- **Playtest Video Clips:** Drop `.mp4`, `.webm`, or `.mov` clips recorded with **Unity Recorder** or OBS into `docs/captures/<session>/` (or click **+ Import Media** / drag-and-drop in **Captures**). Pause on any frame and drag-to-crop — Mise Maker saves a timestamped PNG crop so your coding agent sees the exact frame via MCP `review_inspect_capture`.
- **Custom Tabs:** Pair your mirrored JSON tables with a custom tab in `.mise-maker/tabs/*.tsx` using `@mise-maker/sdk` (`useGameData`, `useCustomReview`).

---

## 5. Verification Checklist Before Playtest Handoff

1. Call MCP `mise_status` and confirm the Unity repo path is active.
2. Verify **Assets** discovers your Unity art/audio files (with zero `.meta` or `Library/` noise).
3. Enter Play Mode in the Unity Editor, press `\`, and verify the screenshot + `.meta.json` lands in **Captures**.
4. Verify **Performance** receives live frame telemetry and **Tuning** / custom tabs load cleanly.


## Direct Verification Jump (`mise/jump_to` & Checkpoints)
- The scaffolded `MiseBridge.cs` supports `MiseBridge.RegisterCheckpoint(id, label, handler, scene)` and `MiseBridge.OnVerifyJump` out of the box.
- Reads `MISE_VERIFY_TARGET` in `Start()` for **Play & Jump** boot warps and reports `consumed_boot_jump: true` on heartbeats.
- Parses `mise/jump_to` (async scene load, checkpoint callback, `playerTransform.position`, `Camera.main` pose), `mise/teleport_player`, and `mise/teleport_camera` from heartbeat `commands`.
