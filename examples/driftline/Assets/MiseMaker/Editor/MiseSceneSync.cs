#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace MiseMaker.Editor
{
    /// <summary>
    /// 1-Way Unity Scene -> Mise Maker Read-Only World Mirror exporter.
    /// Automatically refreshes Assets/StreamingAssets/Scenes/<SceneName>.scene.json whenever you save a scene in Unity
    /// (or run Mise Maker -> Export Scene Snapshot).
    /// Keeps all transforms in Unity-native left-handed (X, Y, Z) so Inspector readouts,
    /// 3D Spatial Pins, and MCP agent prompts match Unity 1:1.
    /// </summary>
    [InitializeOnLoad]
    public static class MiseSceneSync
    {
        internal const string OutputFolder = "Assets/StreamingAssets/Scenes";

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
            int spriteCount = 0;
            int meshCount = 0;
            Camera mainCam = null;

            foreach (var root in roots)
            {
                CollectRecursive(root, exportedObjects, usedIds, ref spriteCount, ref meshCount, ref mainCam);
            }

            bool is2D = mainCam != null && mainCam.orthographic && spriteCount > 0 && meshCount == 0;
            string sceneName = string.IsNullOrWhiteSpace(scene.name) ? "Untitled" : scene.name;
            string sceneId = SanitizeId(sceneName);
            string sourcePath = string.IsNullOrWhiteSpace(scene.path) ? $"Assets/Scenes/{sceneName}.unity" : scene.path.Replace("\\", "/");

            var sb = new StringBuilder(4096);
            sb.AppendLine("{");
            sb.AppendLine($"  \"id\": \"{Escape(sceneId)}\",");
            sb.AppendLine($"  \"name\": \"{Escape(sceneName)} (Unity)\",");
            sb.AppendLine($"  \"dimension\": \"{(is2D ? "2d" : "3d")}\",");
            sb.AppendLine("  \"engine\": \"unity\",");
            sb.AppendLine("  \"readOnly\": true,");
            sb.AppendLine("  \"coordinateSystem\": \"left-handed\",");
            sb.AppendLine("  \"unitSize\": 1,");
            sb.AppendLine("  \"rotationUnit\": \"deg\",");
            sb.AppendLine($"  \"sourceScene\": \"{Escape(sourcePath)}\",");
            sb.AppendLine($"  \"exportedAt\": \"{DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture)}\",");
            sb.AppendLine("  \"objects\": [");
            for (int i = 0; i < exportedObjects.Count; i++)
            {
                sb.Append(exportedObjects[i]);
                sb.AppendLine(i + 1 < exportedObjects.Count ? "," : "");
            }
            sb.AppendLine("  ]");
            sb.AppendLine("}");

            Directory.CreateDirectory(OutputFolder);
            string filePath = Path.Combine(OutputFolder, $"{SanitizeFileName(sceneName)}.scene.json");
            string tmpPath = filePath + ".tmp";
            File.WriteAllText(tmpPath, sb.ToString(), new UTF8Encoding(false));
            if (File.Exists(filePath)) File.Delete(filePath);
            File.Move(tmpPath, filePath);

            if (!quiet)
            {
                Debug.Log($"[MiseMaker] Exported Unity scene mirror ({exportedObjects.Count} objects) -> {filePath}");
            }
            return filePath;
        }

        private static void CollectRecursive(
            GameObject go,
            List<string> outObjects,
            HashSet<string> usedIds,
            ref int spriteCount,
            ref int meshCount,
            ref Camera mainCam)
        {
            if (go == null || !go.activeInHierarchy) return;
            if ((go.hideFlags & HideFlags.HideInHierarchy) != 0) return;
            if (go.CompareTag("EditorOnly")) return;

            var cam = go.GetComponent<Camera>();
            var lightComp = go.GetComponent<Light>();
            var renderer = go.GetComponent<Renderer>();
            var spriteRenderer = go.GetComponent<SpriteRenderer>();
            var collider = go.GetComponent<Collider>();
            var meshFilter = go.GetComponent<MeshFilter>();

            if (cam != null && (mainCam == null || go.CompareTag("MainCamera"))) mainCam = cam;
            if (spriteRenderer != null) spriteCount++;
            else if (renderer != null) meshCount++;

            bool isSignificant =
                cam != null ||
                lightComp != null ||
                renderer != null ||
                collider != null ||
                go.CompareTag("Player") ||
                go.CompareTag("Enemy") ||
                go.CompareTag("Respawn");

            if (isSignificant)
            {
                outObjects.Add(SerializeObject(go, cam, lightComp, renderer, collider, meshFilter, usedIds));
            }

            var tr = go.transform;
            for (int i = 0; i < tr.childCount; i++)
            {
                CollectRecursive(tr.GetChild(i).gameObject, outObjects, usedIds, ref spriteCount, ref meshCount, ref mainCam);
            }
        }

        private static string SerializeObject(
            GameObject go,
            Camera cam,
            Light lightComp,
            Renderer renderer,
            Collider collider,
            MeshFilter meshFilter,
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
            string assetRel = ResolveModelAssetRel(meshFilter, renderer);
            string kind = InferKind(go, cam, lightComp);
            string shape = InferShape(go, cam, lightComp, kind);
            string color = InferColor(kind, lightComp);

            Vector3 pos = go.transform.position;
            Vector3 rot = go.transform.eulerAngles;
            Vector3 scl = go.transform.lossyScale;

            Vector3 boundsSize = Vector3.zero;
            if (renderer != null && renderer.bounds.size.sqrMagnitude > 0.0001f)
            {
                boundsSize = renderer.bounds.size;
            }
            else if (collider != null && collider.bounds.size.sqrMagnitude > 0.0001f)
            {
                boundsSize = collider.bounds.size;
            }

            var comps = new List<string>();
            foreach (var c in go.GetComponents<Component>())
            {
                if (c == null || c is Transform) continue;
                string typeName = c.GetType().Name;
                if (!comps.Contains(typeName)) comps.Add(typeName);
            }

            var sb = new StringBuilder(512);
            sb.Append("    { ");
            sb.Append($"\"id\": \"{Escape(id)}\", ");
            sb.Append($"\"label\": \"{Escape(go.name)}\", ");
            sb.Append($"\"kind\": \"{Escape(kind)}\", ");
            sb.Append($"\"shape\": \"{Escape(shape)}\", ");
            sb.Append($"\"color\": \"{Escape(color)}\", ");
            sb.Append($"\"hierarchyPath\": \"{Escape(hierarchyPath)}\", ");
            if (!string.IsNullOrEmpty(prefabPath))
            {
                sb.Append($"\"prefabPath\": \"{Escape(prefabPath.Replace("\\", "/"))}\", ");
            }
            if (!string.IsNullOrEmpty(assetRel))
            {
                sb.Append($"\"asset\": \"{Escape(assetRel)}\", ");
            }
            sb.Append($"\"tag\": \"{Escape(go.tag)}\", ");
            sb.Append($"\"layer\": \"{Escape(LayerMask.LayerToName(go.layer))}\", ");
            sb.Append($"\"position\": [{Fmt(pos.x)}, {Fmt(pos.y)}, {Fmt(pos.z)}], ");
            sb.Append($"\"rotation\": [{Fmt(rot.x, "F1")}, {Fmt(rot.y, "F1")}, {Fmt(rot.z, "F1")}], ");
            sb.Append($"\"scale\": [{Fmt(scl.x)}, {Fmt(scl.y)}, {Fmt(scl.z)}]");
            if (boundsSize.sqrMagnitude > 0.0001f && string.IsNullOrEmpty(assetRel))
            {
                float lx = Mathf.Max(0.2f, boundsSize.x / Mathf.Max(0.001f, Mathf.Abs(scl.x)));
                float ly = Mathf.Max(0.2f, boundsSize.y / Mathf.Max(0.001f, Mathf.Abs(scl.y)));
                float lz = Mathf.Max(0.2f, boundsSize.z / Mathf.Max(0.001f, Mathf.Abs(scl.z)));
                sb.Append($", \"size\": [{Fmt(lx)}, {Fmt(ly)}, {Fmt(lz)}]");
            }
            if (cam != null)
            {
                sb.Append($", \"fov\": {Fmt(cam.fieldOfView, "F1")}");
            }
            if (lightComp != null)
            {
                sb.Append($", \"lightIntensity\": {Fmt(lightComp.intensity)}");
            }
            if (comps.Count > 0)
            {
                sb.Append(", \"components\": [");
                for (int i = 0; i < comps.Count; i++)
                {
                    if (i > 0) sb.Append(", ");
                    sb.Append($"\"{Escape(comps[i])}\"");
                }
                sb.Append("]");
            }
            sb.Append(" }");
            return sb.ToString();
        }

        private static string ResolveModelAssetRel(MeshFilter mf, Renderer renderer)
        {
            Mesh mesh = mf != null ? mf.sharedMesh : (renderer is SkinnedMeshRenderer smr ? smr.sharedMesh : null);
            if (mesh == null) return null;
            string assetPath = AssetDatabase.GetAssetPath(mesh);
            if (string.IsNullOrEmpty(assetPath)) return null;
            string norm = assetPath.Replace("\\", "/");
            if (!norm.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase)) return null;
            string ext = Path.GetExtension(norm).ToLowerInvariant();
            if (ext != ".glb" && ext != ".gltf" && ext != ".fbx" && ext != ".obj") return null;
            return norm.Substring("Assets/".Length);
        }

        private static string InferKind(GameObject go, Camera cam, Light lightComp)
        {
            if (cam != null || go.CompareTag("MainCamera")) return "camera";
            if (lightComp != null) return "light";
            if (go.CompareTag("Player")) return "player";
            if (go.CompareTag("Enemy")) return "enemy";
            string lower = go.name.ToLowerInvariant();
            if (lower.Contains("player") || lower.Contains("spawn")) return "player";
            if (lower.Contains("rival") || lower.Contains("enemy") || lower.Contains("sentry")) return "enemy";
            if (lower.Contains("boost") || lower.Contains("pickup") || lower.Contains("coin") || lower.Contains("checkpoint")) return "pickup";
            if (lower.Contains("gantry") || lower.Contains("stand") || lower.Contains("wall") || lower.Contains("road") || lower.Contains("track") || lower.Contains("garage") || lower.Contains("tower")) return "architecture";
            return "prop";
        }

        private static string InferShape(GameObject go, Camera cam, Light lightComp, string kind)
        {
            if (cam != null) return "camera";
            if (lightComp != null) return "light";
            if (kind == "player") return "spawn";
            if (kind == "enemy") return "capsule";
            string lower = go.name.ToLowerInvariant();
            if (lower.Contains("pylon") || lower.Contains("cone") || lower.Contains("tree") || lower.Contains("column")) return "cylinder";
            if (lower.Contains("checkpoint") || lower.Contains("trigger")) return "marker";
            return "box";
        }

        private static string InferColor(string kind, Light lightComp)
        {
            if (lightComp != null)
            {
                return "#" + ColorUtility.ToHtmlStringRGB(lightComp.color);
            }
            switch (kind)
            {
                case "camera": return "#4ecdc4";
                case "player": return "#52c47d";
                case "enemy": return "#e63946";
                case "pickup": return "#f4c430";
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
            return (s ?? string.Empty)
                .Replace("\\", "\\\\")
                .Replace("\"", "\\\"")
                .Replace("\n", "\\n")
                .Replace("\r", "");
        }
    }
}
#endif
