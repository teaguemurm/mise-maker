#if UNITY_EDITOR
using System;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace MiseMaker.Editor
{
    /// <summary>
    /// Automatic two-way ScriptableObject <-> JSON mirror for Mise Maker's Tuning tab.
    /// - JSON edited in Mise Maker -> auto-updates the matching ScriptableObject via FromJsonOverwrite (preserves .meta GUIDs).
    /// - ScriptableObject edited & saved in Unity Inspector -> auto-exports updated JSON to Assets/StreamingAssets/Tuning/.
    /// - Initial bulk export: Mise Maker -> Export ScriptableObjects to JSON.
    /// </summary>
    public sealed class MiseTuningSync : AssetPostprocessor
    {
        internal const string MirrorFolder = "Assets/StreamingAssets/Tuning";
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

            string nextJson = EditorJsonUtility.ToJson(so, true) + "\n";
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
