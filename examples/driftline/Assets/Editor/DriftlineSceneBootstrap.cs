#if UNITY_EDITOR
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Driftline.Editor
{
    /// <summary>
    /// Automatically opens Assets/Scenes/CoastalCircuit.unity when opening the project in Unity Editor
    /// on a blank/untitled scene (e.g., fresh clone without Library/LastSceneManagerSetup.txt).
    /// </summary>
    [InitializeOnLoad]
    public static class DriftlineSceneBootstrap
    {
        private const string DefaultScenePath = "Assets/Scenes/CoastalCircuit.unity";
        private const string SessionKey = "Driftline.AutoOpenedDefaultScene";

        static DriftlineSceneBootstrap()
        {
            if (Application.isBatchMode) return;
            if (SessionState.GetBool(SessionKey, false)) return;
            SessionState.SetBool(SessionKey, true);

            EditorApplication.delayCall += () =>
            {
                if (EditorApplication.isPlayingOrWillChangePlaymode) return;
                var active = SceneManager.GetActiveScene();
                if (!string.IsNullOrEmpty(active.path)) return;
                if (!System.IO.File.Exists(DefaultScenePath)) return;
                EditorSceneManager.OpenScene(DefaultScenePath, OpenSceneMode.Single);
            };
        }
    }
}
#endif
