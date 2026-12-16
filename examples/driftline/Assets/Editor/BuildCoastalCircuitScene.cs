#if UNITY_EDITOR
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Driftline.Editor
{
    /// <summary>
    /// Generates and saves the polished playable Assets/Scenes/CoastalCircuit.unity scene
    /// using native CC0 Kenney .obj+.mtl 3D models, CC0 Kenney UI Pack 9-sliced sprites,
    /// CC0 Kenney audio clips, TrackSplineBuilder 3D deck + guardrails, smooth spline-grounded
    /// ArcadeCarController + Drift Mini-Turbo, RivalCarAI, RaceManager, DriftlineHUD, and MiseBridge.
    /// </summary>
    public static class BuildCoastalCircuitScene
    {
        private const string ScenePath = "Assets/Scenes/CoastalCircuit.unity";
        private const string MatDir = "Assets/Art/Materials";

        [MenuItem("Driftline/Rebuild Playable CoastalCircuit Scene")]
        public static void BuildSceneBatch()
        {
            ConfigureUiSprites();
            Directory.CreateDirectory(MatDir);
            Directory.CreateDirectory("Assets/Scenes");

            var matOcean = CreateOrLoadMat("CoastalOcean.mat", new Color(0.09f, 0.34f, 0.52f, 1f), 0.78f);
            var matIsland = CreateOrLoadMat("HarborTurf.mat", new Color(0.28f, 0.45f, 0.30f, 1f), 0.12f);
            var matSkid = CreateOrLoadTrailMat("TireSkidMat.mat", new Color(0.07f, 0.08f, 0.09f, 0.72f));
            var matBoostTrail = CreateOrLoadTrailMat("BoostFlameMat.mat", new Color(1.0f, 0.78f, 0.18f, 0.92f));
            AssetDatabase.SaveAssets();

            var handling = AssetDatabase.LoadAssetAtPath<VehicleHandlingConfig>("Assets/Data/VehicleHandlingConfig.asset");
            var engineClip = AssetDatabase.LoadAssetAtPath<AudioClip>("Assets/Audio/engine_loop.ogg");
            var driftClip = AssetDatabase.LoadAssetAtPath<AudioClip>("Assets/Audio/drift_tire_screech.ogg");
            var boostClip = AssetDatabase.LoadAssetAtPath<AudioClip>("Assets/Audio/boost_whoosh.ogg");
            var lapClip = AssetDatabase.LoadAssetAtPath<AudioClip>("Assets/Audio/lap_chime.ogg");

            var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
            RenderSettings.ambientMode = UnityEngine.Rendering.AmbientMode.Trilight;
            RenderSettings.ambientSkyColor = new Color(0.55f, 0.72f, 0.88f, 1f);
            RenderSettings.ambientEquatorColor = new Color(0.42f, 0.46f, 0.50f, 1f);
            RenderSettings.ambientGroundColor = new Color(0.22f, 0.28f, 0.22f, 1f);
            RenderSettings.fog = true;
            RenderSettings.fogColor = new Color(0.64f, 0.79f, 0.90f, 1f);
            RenderSettings.fogMode = FogMode.ExponentialSquared;
            RenderSettings.fogDensity = 0.0018f;

            // 1. Lighting
            var lightingRoot = new GameObject("Lighting");
            var sunGo = new GameObject("CoastalSunLight");
            sunGo.transform.SetParent(lightingRoot.transform, false);
            sunGo.transform.position = new Vector3(0f, 36f, 0f);
            sunGo.transform.rotation = Quaternion.Euler(42f, -30f, 0f);
            var sun = sunGo.AddComponent<Light>();
            sun.type = LightType.Directional;
            sun.color = new Color(1.0f, 0.94f, 0.82f, 1f);
            sun.intensity = 1.35f;
            sun.shadows = LightShadows.Soft;

            // 2. Circuit Track & Coastal Environment
            var circuitRoot = new GameObject("Circuit");

            var trackGo = new GameObject("TrackSpline");
            trackGo.transform.SetParent(circuitRoot.transform, false);
            trackGo.transform.position = new Vector3(0f, 0.12f, 0f);
            var trackBuilder = trackGo.AddComponent<TrackSplineBuilder>();
            trackBuilder.RebuildTrack();
            MiseMaker.Editor.MiseSceneSync.ExportProceduralMeshObj(
                trackGo.GetComponent<MeshFilter>().sharedMesh,
                trackGo.GetComponent<MeshRenderer>(),
                "CoastalCircuit",
                "trackspline"
            );

            // Fit coastal island generously around the loaded spline bounds
            Bounds trackBounds = new Bounds(Vector3.zero, new Vector3(160f, 4f, 120f));
            if (trackBuilder.CenterlinePoints.Count > 0)
            {
                trackBounds = new Bounds(trackBuilder.CenterlinePoints[0], Vector3.one);
                foreach (var pt in trackBuilder.CenterlinePoints) trackBounds.Encapsulate(pt);
            }

            var oceanGo = GameObject.CreatePrimitive(PrimitiveType.Plane);
            oceanGo.name = "CoastalOcean";
            oceanGo.transform.SetParent(circuitRoot.transform, false);
            oceanGo.transform.position = new Vector3(trackBounds.center.x, -3.2f, trackBounds.center.z);
            oceanGo.transform.localScale = new Vector3(70f, 1f, 70f);
            oceanGo.GetComponent<MeshRenderer>().sharedMaterial = matOcean;
            Object.DestroyImmediate(oceanGo.GetComponent<Collider>());

            var islandGo = GameObject.CreatePrimitive(PrimitiveType.Cube);
            islandGo.name = "HarborIsland";
            islandGo.transform.SetParent(circuitRoot.transform, false);
            islandGo.transform.position = new Vector3(trackBounds.center.x, -1.75f, trackBounds.center.z);
            islandGo.transform.localScale = new Vector3(trackBounds.size.x + 76f, 3.0f, trackBounds.size.z + 72f);
            islandGo.GetComponent<MeshRenderer>().sharedMaterial = matIsland;

            // 3. Player Car (Real Kenney race.obj + VisualRoot + Skid/Boost Trails + Audio + MiseBridge)
            var vehiclesRoot = new GameObject("Vehicles");
            var startSample = trackBuilder.SampleAtDistance(Mathf.Max(0f, trackBuilder.TotalLength - 4.5f));

            var playerGo = new GameObject("PlayerCar");
            playerGo.tag = "Player";
            playerGo.transform.SetParent(vehiclesRoot.transform, false);
            playerGo.transform.position = startSample.Position + startSample.Up * 0.04f;
            playerGo.transform.rotation = Quaternion.LookRotation(startSample.Forward, startSample.Up);

            var playerRb = playerGo.AddComponent<Rigidbody>();
            playerRb.isKinematic = true;
            playerRb.useGravity = false;
            var playerCol = playerGo.AddComponent<BoxCollider>();
            playerCol.center = new Vector3(0f, 0.55f, 0f);
            playerCol.size = new Vector3(1.85f, 1.0f, 3.8f);

            var playerVisual = new GameObject("VisualRoot");
            playerVisual.transform.SetParent(playerGo.transform, false);
            InstantiateKenneyModel("ApexGT_Model", "Assets/Art/Models/race.obj", playerVisual.transform, 1.48f, 0f, centerXZ: true);

            var leftSkid = CreateTrail("LeftSkidTrail", playerVisual.transform, new Vector3(-0.72f, 0.06f, -1.15f), 0.28f, 1.35f, matSkid);
            var rightSkid = CreateTrail("RightSkidTrail", playerVisual.transform, new Vector3(0.72f, 0.06f, -1.15f), 0.28f, 1.35f, matSkid);
            var leftBoost = CreateTrail("LeftBoostTrail", playerVisual.transform, new Vector3(-0.32f, 0.42f, -1.95f), 0.34f, 0.26f, matBoostTrail);
            var rightBoost = CreateTrail("RightBoostTrail", playerVisual.transform, new Vector3(0.32f, 0.42f, -1.95f), 0.34f, 0.26f, matBoostTrail);

            // 4. Main Camera with ChaseCameraFollow
            var camGo = new GameObject("Main Camera");
            camGo.tag = "MainCamera";
            camGo.transform.position = playerGo.transform.TransformPoint(new Vector3(0f, 4.3f, -10.8f));
            camGo.transform.rotation = Quaternion.LookRotation(
                (playerGo.transform.TransformPoint(new Vector3(0f, 1.5f, 8.0f)) - camGo.transform.position).normalized,
                Vector3.up);
            var cam = camGo.AddComponent<Camera>();
            cam.fieldOfView = 62f;
            cam.clearFlags = CameraClearFlags.Skybox;
            cam.nearClipPlane = 0.25f;
            cam.farClipPlane = 900f;
            camGo.AddComponent<AudioListener>();

            var playerCtrl = playerGo.AddComponent<ArcadeCarController>();
            playerCtrl.handling = handling;
            playerCtrl.trackBuilder = trackBuilder;
            playerCtrl.visualRoot = playerVisual.transform;
            playerCtrl.chaseCamera = cam;
            playerCtrl.engineClip = engineClip;
            playerCtrl.driftClip = driftClip;
            playerCtrl.boostClip = boostClip;
            playerCtrl.leftSkidTrail = leftSkid;
            playerCtrl.rightSkidTrail = rightSkid;
            playerCtrl.leftBoostTrail = leftBoost;
            playerCtrl.rightBoostTrail = rightBoost;

            var chase = camGo.AddComponent<ChaseCameraFollow>();
            chase.target = playerGo.transform;
            chase.carController = playerCtrl;

            var bridge = playerGo.AddComponent<MiseMaker.MiseBridge>();
            bridge.playerTransform = playerGo.transform;

            // 5. Rivals (Real Kenney race-future.obj following the spline cleanly!)
            var rivalsRoot = new GameObject("Rivals");
            rivalsRoot.transform.SetParent(vehiclesRoot.transform, false);

            var rival1 = CreateRivalCar("RivalCar_01", rivalsRoot.transform, trackBuilder, playerCtrl, 8.5f, -2.6f, 33.5f);
            var rival2 = CreateRivalCar("RivalCar_02", rivalsRoot.transform, trackBuilder, playerCtrl, 19.0f, 2.6f, 31.5f);

            // 6. Real Kenney Racing Kit Landmarks anchored cleanly to the spline!
            var landmarksRoot = new GameObject("Landmarks");
            landmarksRoot.transform.SetParent(circuitRoot.transform, false);

            var lineSample = trackBuilder.SampleAtDistance(0f);
            PlaceKenneyLandmark("StartFinishGantry", "Assets/Art/Models/overheadLights.obj", landmarksRoot.transform,
                lineSample.Position, Quaternion.LookRotation(lineSample.Forward, Vector3.up), 13.5f, 0f);

            // Place Grandstand, Pit Garage & Banner Tower cleanly outside the start straight, facing the track
            Vector3 outerNormal = -lineSample.Right;
            PlaceKenneyLandmark("HarborGrandstand", "Assets/Art/Models/grandStandCovered.obj", landmarksRoot.transform,
                lineSample.Position + outerNormal * (lineSample.Width * 0.5f + 13.5f) - lineSample.Forward * 3f,
                Quaternion.LookRotation(-outerNormal, Vector3.up), 11.5f, 180f);
            PlaceKenneyLandmark("PitLaneGarage", "Assets/Art/Models/pitsGarage.obj", landmarksRoot.transform,
                lineSample.Position + outerNormal * (lineSample.Width * 0.5f + 13.5f) + lineSample.Forward * 17f,
                Quaternion.LookRotation(-outerNormal, Vector3.up), 11.0f, 180f);
            PlaceKenneyLandmark("StartBannerTower", "Assets/Art/Models/bannerTowerRed.obj", landmarksRoot.transform,
                lineSample.Position + lineSample.Right * (lineSample.Width * 0.5f + 6.5f) + lineSample.Forward * 4f,
                Quaternion.LookRotation(-lineSample.Right, Vector3.up), 9.0f, 0f);
            PlaceKenneyLandmark("FinishCheckersFlag", "Assets/Art/Models/flagCheckers.obj", landmarksRoot.transform,
                lineSample.Position + lineSample.Right * (lineSample.Width * 0.5f + 3.2f) - lineSample.Forward * 1.5f,
                Quaternion.LookRotation(-lineSample.Right, Vector3.up), 5.0f, 0f);

            // Light post on start straight
            var floodPost = PlaceKenneyLandmark("StartLineFloodlight", "Assets/Art/Models/lightPostLarge.obj", lightingRoot.transform,
                lineSample.Position + lineSample.Right * (lineSample.Width * 0.5f + 4.5f) - lineSample.Forward * 8f,
                Quaternion.LookRotation(-lineSample.Right, Vector3.up), 10.0f, 0f);
            var floodLight = floodPost.AddComponent<Light>();
            floodLight.type = LightType.Point;
            floodLight.color = new Color(1f, 0.90f, 0.70f, 1f);
            floodLight.intensity = 2.4f;
            floodLight.range = 24f;

            // Barriers, Billboards, Cones & Coastal Pines placed cleanly along track landmarks
            var propsRoot = new GameObject("Props");
            propsRoot.transform.SetParent(circuitRoot.transform, false);

            var s25 = trackBuilder.SampleAtDistance(trackBuilder.TotalLength * 0.24f);
            var s50 = trackBuilder.SampleAtDistance(trackBuilder.TotalLength * 0.52f);
            var s60 = trackBuilder.SampleAtDistance(trackBuilder.TotalLength * 0.60f);
            var s78 = trackBuilder.SampleAtDistance(trackBuilder.TotalLength * 0.78f);

            PlaceKenneyLandmark("SweeperBillboard", "Assets/Art/Models/billboard.obj", propsRoot.transform,
                s25.Position - s25.Right * (s25.Width * 0.5f + 7.5f), Quaternion.LookRotation(s25.Right, Vector3.up), 7.5f, 180f);
            PlaceKenneyLandmark("QuayHairpin_OuterWall", "Assets/Art/Models/barrierRed.obj", propsRoot.transform,
                s50.Position - s50.Right * (s50.Width * 0.5f + 2.8f), Quaternion.LookRotation(s50.Right, Vector3.up), 10.0f, 0f);
            PlaceKenneyLandmark("QuayHairpin_ExitWall", "Assets/Art/Models/barrierWhite.obj", propsRoot.transform,
                s60.Position - s60.Right * (s60.Width * 0.5f + 2.8f), Quaternion.LookRotation(s60.Right, Vector3.up), 10.0f, 0f);
            PlaceKenneyLandmark("ApexCone_01", "Assets/Art/Models/cone.obj", propsRoot.transform,
                s78.Position + s78.Right * (s78.Width * 0.5f + 2.2f), Quaternion.identity, 1.6f, 0f);
            PlaceKenneyLandmark("ApexCone_02", "Assets/Art/Models/pylon.obj", propsRoot.transform,
                s78.Position + s78.Right * (s78.Width * 0.5f + 2.6f) + s78.Forward * 3.5f, Quaternion.identity, 6.5f, 0f);

            // Cluster of Kenney coastal pine trees around the island perimeter
            float[] treeFracs = { 0.14f, 0.18f, 0.34f, 0.42f, 0.70f, 0.86f };
            for (int i = 0; i < treeFracs.Length; i++)
            {
                var ts = trackBuilder.SampleAtDistance(trackBuilder.TotalLength * treeFracs[i]);
                float side = (i % 2 == 0) ? -1f : 1f;
                Vector3 treePos = ts.Position + ts.Right * (side * (ts.Width * 0.5f + 11.5f + (i % 3) * 3.0f));
                treePos.y = -0.25f;
                PlaceKenneyLandmark($"CoastalPine_{i + 1:00}", "Assets/Art/Models/treeLarge.obj", propsRoot.transform,
                    treePos, Quaternion.Euler(0f, i * 57f, 0f), 8.5f + (i % 2) * 2.0f, 0f);
            }

            // 7. RaceManager & Kenney UI Pack Canvas HUD
            var gameRoot = new GameObject("GameSystems");
            var raceMgr = gameRoot.AddComponent<RaceManager>();
            raceMgr.playerCar = playerCtrl;
            raceMgr.rivals = new[] { rival1, rival2 };
            raceMgr.trackBuilder = trackBuilder;
            raceMgr.lapChimeClip = lapClip;

            var hud = gameRoot.AddComponent<DriftlineHUD>();
            hud.playerCar = playerCtrl;
            hud.raceManager = raceMgr;
            hud.panelDarkSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_panel_dark.png");
            hud.panelInsetSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_panel_inset.png");
            hud.badgeGoldSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_badge_gold.png");
            hud.badgeEmeraldSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_badge_emerald.png");
            hud.badgeRedSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_badge_red.png");
            hud.barBgSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_bar_bg.png");
            hud.barFillGoldSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_bar_fill_gold.png");
            hud.barFillEmeraldSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_bar_fill_emerald.png");
            hud.keycapSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_keycap.png");
            hud.chevronSprite = AssetDatabase.LoadAssetAtPath<Sprite>("Assets/Art/UI/ui_chevron_gold.png");
            hud.titleFont = AssetDatabase.LoadAssetAtPath<Font>("Assets/Art/UI/KenneyFuture.ttf");
            hud.bodyFont = AssetDatabase.LoadAssetAtPath<Font>("Assets/Art/UI/KenneyFutureNarrow.ttf");

            EditorSceneManager.SaveScene(scene, ScenePath);
            AssetDatabase.SaveAssets();
            Debug.Log("[Driftline] Built and saved polished playable CoastalCircuit.unity with Kenney 3D models & Kenney UI Pack HUD!");
        }

        private static void ConfigureUiSprites()
        {
            string[] slicedPanels = {
                "Assets/Art/UI/ui_panel_dark.png",
                "Assets/Art/UI/ui_panel_inset.png",
                "Assets/Art/UI/ui_badge_gold.png",
                "Assets/Art/UI/ui_badge_emerald.png",
                "Assets/Art/UI/ui_badge_red.png",
                "Assets/Art/UI/ui_keycap.png",
            };
            foreach (var p in slicedPanels)
            {
                ConfigureSpriteAsset(p, new Vector4(12f, 12f, 12f, 12f));
            }
            string[] bars = {
                "Assets/Art/UI/ui_bar_bg.png",
                "Assets/Art/UI/ui_bar_fill_gold.png",
                "Assets/Art/UI/ui_bar_fill_emerald.png",
            };
            foreach (var p in bars)
            {
                ConfigureSpriteAsset(p, new Vector4(8f, 6f, 8f, 6f));
            }
            ConfigureSpriteAsset("Assets/Art/UI/ui_chevron_gold.png", Vector4.zero);
        }

        private static void ConfigureSpriteAsset(string assetPath, Vector4 border)
        {
            var imp = AssetImporter.GetAtPath(assetPath) as TextureImporter;
            if (imp == null) return;
            imp.textureType = TextureImporterType.Sprite;
            imp.spriteImportMode = SpriteImportMode.Single;
            imp.spriteBorder = border;
            imp.mipmapEnabled = false;
            imp.filterMode = FilterMode.Bilinear;
            imp.textureCompression = TextureImporterCompression.Uncompressed;
            imp.SaveAndReimport();
        }

        private static GameObject InstantiateKenneyModel(string name, string assetPath, Transform parent, float scale, float yawFixDeg, bool centerXZ = true)
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(assetPath);
            GameObject inst;
            if (prefab != null)
            {
                inst = (GameObject)PrefabUtility.InstantiatePrefab(prefab);
                inst.name = name;
            }
            else
            {
                inst = GameObject.CreatePrimitive(PrimitiveType.Cube);
                inst.name = name;
                Debug.LogWarning($"[Driftline] Model not found at {assetPath}, using fallback cube.");
            }
            inst.transform.SetParent(parent, false);
            inst.transform.localPosition = Vector3.zero;
            inst.transform.localRotation = Quaternion.Euler(0f, yawFixDeg, 0f);
            inst.transform.localScale = Vector3.one * scale;

            // Ground model cleanly so its lowest vertex rests at local y = 0, and center off-origin Kenney tile pivots in XZ
            var renderers = inst.GetComponentsInChildren<Renderer>();
            if (renderers.Length > 0)
            {
                Bounds b = renderers[0].bounds;
                for (int i = 1; i < renderers.Length; i++) b.Encapsulate(renderers[i].bounds);
                Vector3 worldOffset = new Vector3(
                    centerXZ ? (parent.position.x - b.center.x) : 0f,
                    parent.position.y - b.min.y,
                    centerXZ ? (parent.position.z - b.center.z) : 0f
                );
                inst.transform.position += worldOffset;
            }
            return inst;
        }

        private static GameObject PlaceKenneyLandmark(string name, string assetPath, Transform parent, Vector3 worldPos, Quaternion rot, float scale, float yawFixDeg = 0f)
        {
            var holder = new GameObject(name);
            holder.transform.SetParent(parent, false);
            holder.transform.SetPositionAndRotation(worldPos, rot);
            InstantiateKenneyModel($"{name}_Mesh", assetPath, holder.transform, scale, yawFixDeg, centerXZ: true);
            return holder;
        }

        private static RivalCarAI CreateRivalCar(string name, Transform parent, TrackSplineBuilder track, ArcadeCarController player,
            float startDist, float laneOffset, float speedMs)
        {
            var s = track.SampleAtDistance(startDist);
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            go.transform.position = s.Position + s.Right * laneOffset + s.Up * 0.04f;
            go.transform.rotation = Quaternion.LookRotation(s.Forward, s.Up);

            var vis = new GameObject("VisualRoot");
            vis.transform.SetParent(go.transform, false);
            InstantiateKenneyModel($"{name}_Model", "Assets/Art/Models/race-future.obj", vis.transform, 1.48f, 0f, centerXZ: true);

            var ai = go.AddComponent<RivalCarAI>();
            ai.trackBuilder = track;
            ai.playerCar = player;
            ai.visualRoot = vis.transform;
            ai.startDistanceOffset = startDist;
            ai.preferredLaneOffset = laneOffset;
            ai.cruiseSpeedMs = speedMs;
            return ai;
        }

        private static TrailRenderer CreateTrail(string name, Transform parent, Vector3 localPos, float width, float time, Material mat)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            go.transform.localPosition = localPos;
            var tr = go.AddComponent<TrailRenderer>();
            tr.time = time;
            tr.startWidth = width;
            tr.endWidth = width * 0.25f;
            tr.minVertexDistance = 0.25f;
            tr.emitting = false;
            tr.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            tr.receiveShadows = false;
            tr.sharedMaterial = mat;
            return tr;
        }

        private static Material CreateOrLoadMat(string fileName, Color color, float smoothness)
        {
            string path = $"{MatDir}/{fileName}";
            var existing = AssetDatabase.LoadAssetAtPath<Material>(path);
            if (existing != null) return existing;
            Shader shader = Shader.Find("Standard") ?? Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Diffuse");
            var mat = new Material(shader) { color = color };
            if (mat.HasProperty("_Glossiness")) mat.SetFloat("_Glossiness", smoothness);
            AssetDatabase.CreateAsset(mat, path);
            return mat;
        }

        private static Material CreateOrLoadTrailMat(string fileName, Color color)
        {
            string path = $"{MatDir}/{fileName}";
            var existing = AssetDatabase.LoadAssetAtPath<Material>(path);
            if (existing != null) return existing;
            Shader shader = Shader.Find("Sprites/Default") ?? Shader.Find("Unlit/Color") ?? Shader.Find("Standard");
            var mat = new Material(shader) { color = color };
            AssetDatabase.CreateAsset(mat, path);
            return mat;
        }
    }
}
#endif
