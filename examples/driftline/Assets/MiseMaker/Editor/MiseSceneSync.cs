#if UNITY_EDITOR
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
    /// Automatically refreshes Assets/StreamingAssets/Scenes/<SceneName>.scene.json whenever you save a scene in Unity
    /// (or run Mise Maker -> Export Scene Snapshot).
    /// Uses reflection for optional Physics/Physics2D/Tilemap modules so one universal script compiles
    /// cleanly in pure 2D, pure 3D, and hybrid Unity projects.
    /// Keeps all transforms in Unity-native coordinates (left-handed Y-up) so Inspector readouts,
    /// Spatial Pins, and MCP agent prompts match Unity 1:1.
    /// </summary>
    [InitializeOnLoad]
    public static class MiseSceneSync
    {
        internal const string OutputFolder = "Assets/StreamingAssets/Scenes";
        internal const string MeshCacheFolder = "Assets/StreamingAssets/Scenes/_meshes";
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
            string sourcePath = string.IsNullOrWhiteSpace(scene.path) ? $"Assets/Scenes/{sceneName}.unity" : scene.path.Replace("\\", "/");

            var sb = new StringBuilder(4096);
            sb.AppendLine("{");
            sb.AppendLine($"  \"id\": \"{Escape(sceneId)}\",");
            sb.AppendLine($"  \"name\": \"{Escape(sceneName)} (Unity)\",");
            sb.AppendLine($"  \"dimension\": \"{(is2D ? "2d" : "3d")}\",");
            sb.AppendLine("  \"engine\": \"unity\",");
            sb.AppendLine("  \"readOnly\": true,");
            sb.AppendLine("  \"coordinateSystem\": \"left-handed\",");
            if (is2D)
            {
                sb.AppendLine("  \"yAxis\": \"up\",");
                sb.AppendLine("  \"pixelsPerUnit\": 64,");
            }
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
            if (spriteRect != null && spriteRect.Length == 4)
            {
                sb.Append($"\"spriteRect\": [{spriteRect[0]}, {spriteRect[1]}, {spriteRect[2]}, {spriteRect[3]}], ");
            }
            if (texSize != null && texSize.Length == 2)
            {
                sb.Append($"\"textureSize\": [{texSize[0]}, {texSize[1]}], ");
            }
            if (spriteRenderer != null)
            {
                if (spriteRenderer.flipX) sb.Append("\"flipX\": true, ");
                if (spriteRenderer.flipY) sb.Append("\"flipY\": true, ");
                if (spriteRenderer.drawMode != SpriteDrawMode.Simple) sb.Append("\"tiled\": true, ");
            }
            if (renderer != null && renderer.sortingOrder != 0)
            {
                sb.Append($"\"sortingOrder\": {renderer.sortingOrder}, ");
            }
            sb.Append($"\"tag\": \"{Escape(go.tag)}\", ");
            sb.Append($"\"layer\": \"{Escape(LayerMask.LayerToName(go.layer))}\", ");
            sb.Append($"\"position\": [{Fmt(pos.x)}, {Fmt(pos.y)}, {Fmt(pos.z)}], ");
            sb.Append($"\"rotation\": [{Fmt(rot.x, "F1")}, {Fmt(rot.y, "F1")}, {Fmt(rot.z, "F1")}], ");
            sb.Append($"\"scale\": [{Fmt(scl.x)}, {Fmt(scl.y)}, {Fmt(scl.z)}]");
            if (boundsSize.sqrMagnitude > 0.0001f && (string.IsNullOrEmpty(assetRel) || spriteRenderer != null))
            {
                float lx = Mathf.Max(0.15f, boundsSize.x / Mathf.Max(0.001f, Mathf.Abs(scl.x)));
                float ly = Mathf.Max(0.15f, boundsSize.y / Mathf.Max(0.001f, Mathf.Abs(scl.y)));
                float lz = Mathf.Max(0.15f, boundsSize.z / Mathf.Max(0.001f, Mathf.Abs(scl.z)));
                sb.Append($", \"size\": [{Fmt(lx)}, {Fmt(ly)}, {Fmt(lz)}]");
            }
            if (cam != null)
            {
                if (cam.orthographic)
                {
                    float aspect = (cam.aspect > 0.1f && cam.aspect < 10f) ? cam.aspect : 1.7778f;
                    sb.Append($", \"orthographic\": true, \"orthographicSize\": {Fmt(cam.orthographicSize)}, \"aspect\": {Fmt(aspect, "F4")}");
                }
                else
                {
                    sb.Append($", \"fov\": {Fmt(cam.fieldOfView, "F1")}");
                }
            }
            if (lightComp != null)
            {
                sb.Append($", \"lightIntensity\": {Fmt(lightComp.intensity)}");
            }
            if (!string.IsNullOrEmpty(tilemapJson))
            {
                sb.Append($", \"tilemap\": {tilemapJson}");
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
                                pe.Append($"\"asset\": \"{Escape(assetRel)}\"");
                                first = false;
                            }
                            if (tileRect != null && tileRect.Length == 4)
                            {
                                if (!first) pe.Append(", ");
                                pe.Append($"\"rect\": [{tileRect[0]}, {tileRect[1]}, {tileRect[2]}, {tileRect[3]}]");
                                first = false;
                            }
                            if (tileTexSize != null && tileTexSize.Length == 2)
                            {
                                if (!first) pe.Append(", ");
                                pe.Append($"\"texSize\": [{tileTexSize[0]}, {tileTexSize[1]}]");
                                first = false;
                            }
                            if (first) pe.Append("\"color\": \"#64748b\"");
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
                sb.Append($"\"cellSize\": [{Fmt(csX)}, {Fmt(csY)}], ");
                sb.Append($"\"origin\": [{minX}, {minY}], ");
                sb.Append($"\"cols\": {cols}, \"rows\": {rows}, ");
                sb.Append($"\"palette\": [{string.Join(", ", paletteEntries)}], ");
                sb.Append($"\"cells\": [{string.Join(",", cells)}]");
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
            string norm = assetPath.Replace("\\", "/");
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
                string norm = assetPath.Replace("\\", "/");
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
            return $"StreamingAssets/Scenes/_meshes/{stem}.obj";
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
            return (s ?? string.Empty)
                .Replace("\\", "\\\\")
                .Replace("\"", "\\\"")
                .Replace("\n", "\\n")
                .Replace("\r", "");
        }
    }
}
#endif
