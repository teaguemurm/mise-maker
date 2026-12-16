#if UNITY_EDITOR
using System.IO;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

namespace Driftline.Editor
{
    /// <summary>
    /// Generates and saves the complete playable Assets/Scenes/CoastalCircuit.unity scene
    /// with drivable TrackSplineBuilder road, ArcadeCarController player vehicle, ChaseCameraFollow,
    /// RivalCarAI racers, working BoostPadTriggers, MiseBridge, and all coastal landmarks.
    /// </summary>
    public static class BuildCoastalCircuitScene
    {
        private const string ScenePath = "Assets/Scenes/CoastalCircuit.unity";
        private const string MatDir = "Assets/Art/Materials";

        [MenuItem("Driftline/Rebuild Playable CoastalCircuit Scene")]
        public static void BuildSceneBatch()
        {
            Directory.CreateDirectory(MatDir);
            Directory.CreateDirectory("Assets/Scenes");

            var matPlayer = CreateOrLoadMat("PlayerEmerald.mat", new Color(0.24f, 0.76f, 0.48f, 1f), 0.55f);
            var matRival = CreateOrLoadMat("RivalCrimson.mat", new Color(0.88f, 0.24f, 0.28f, 1f), 0.55f);
            var matCabin = CreateOrLoadMat("CabinGlass.mat", new Color(0.14f, 0.19f, 0.26f, 1f), 0.85f);
            var matWheel = CreateOrLoadMat("TireDark.mat", new Color(0.10f, 0.11f, 0.13f, 1f), 0.15f);
            var matStructure = CreateOrLoadMat("HarborConcrete.mat", new Color(0.54f, 0.59f, 0.67f, 1f), 0.20f);
            var matRoof = CreateOrLoadMat("StandNavy.mat", new Color(0.20f, 0.26f, 0.36f, 1f), 0.30f);
            var matBarrierRed = CreateOrLoadMat("BarrierRed.mat", new Color(0.86f, 0.22f, 0.22f, 1f), 0.25f);
            var matBarrierWhite = CreateOrLoadMat("BarrierWhite.mat", new Color(0.92f, 0.91f, 0.87f, 1f), 0.25f);
            var matBoost = CreateOrLoadMat("BoostGold.mat", new Color(0.96f, 0.77f, 0.19f, 1f), 0.75f, new Color(0.75f, 0.52f, 0.05f, 1f));
            var matCone = CreateOrLoadMat("SafetyOrange.mat", new Color(0.95f, 0.45f, 0.14f, 1f), 0.30f);
            var matFoliage = CreateOrLoadMat("CoastalPine.mat", new Color(0.20f, 0.48f, 0.30f, 1f), 0.15f);
            var matTrunk = CreateOrLoadMat("PineTrunk.mat", new Color(0.42f, 0.29f, 0.18f, 1f), 0.10f);
            var matOcean = CreateOrLoadMat("CoastalOcean.mat", new Color(0.11f, 0.31f, 0.46f, 1f), 0.70f);
            var matIsland = CreateOrLoadMat("HarborTurf.mat", new Color(0.27f, 0.42f, 0.31f, 1f), 0.12f);
            var matLightBulb = CreateOrLoadMat("FloodlightGlow.mat", new Color(1.0f, 0.92f, 0.72f, 1f), 0.8f, new Color(0.95f, 0.80f, 0.45f, 1f));
            AssetDatabase.SaveAssets();

            var handling = AssetDatabase.LoadAssetAtPath<VehicleHandlingConfig>("Assets/Data/VehicleHandlingConfig.asset");

            var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
            RenderSettings.ambientLight = new Color(0.32f, 0.36f, 0.42f, 1f);
            RenderSettings.fog = true;
            RenderSettings.fogColor = new Color(0.58f, 0.72f, 0.84f, 1f);
            RenderSettings.fogDensity = 0.0022f;

            // 1. Lighting
            var lightingRoot = new GameObject("Lighting");
            var sunGo = new GameObject("CoastalSunLight");
            sunGo.transform.SetParent(lightingRoot.transform, false);
            sunGo.transform.position = new Vector3(0f, 28f, 0f);
            sunGo.transform.rotation = Quaternion.Euler(42f, -30f, 0f);
            var sun = sunGo.AddComponent<Light>();
            sun.type = LightType.Directional;
            sun.color = new Color(1.0f, 0.91f, 0.76f, 1f);
            sun.intensity = 1.45f;
            sun.shadows = LightShadows.Soft;

            var floodGo = new GameObject("StartLineFloodlight");
            floodGo.transform.SetParent(lightingRoot.transform, false);
            floodGo.transform.position = new Vector3(4.5f, 0f, -26.5f);
            CreateChildPrimitive("Pole", floodGo.transform, PrimitiveType.Cylinder, new Vector3(0f, 4.2f, 0f), new Vector3(0.28f, 4.2f, 0.28f), matStructure, false);
            CreateChildPrimitive("LampHead", floodGo.transform, PrimitiveType.Cube, new Vector3(0f, 8.4f, -0.6f), new Vector3(1.6f, 0.55f, 1.1f), matLightBulb, false);
            var floodLight = floodGo.AddComponent<Light>();
            floodLight.type = LightType.Point;
            floodLight.color = new Color(1.0f, 0.90f, 0.70f, 1f);
            floodLight.intensity = 2.6f;
            floodLight.range = 24f;

            // 2. Circuit Track & Coastal Environment
            var circuitRoot = new GameObject("Circuit");

            var oceanGo = GameObject.CreatePrimitive(PrimitiveType.Plane);
            oceanGo.name = "CoastalOcean";
            oceanGo.transform.SetParent(circuitRoot.transform, false);
            oceanGo.transform.position = new Vector3(6f, -3.5f, -4f);
            oceanGo.transform.localScale = new Vector3(45f, 1f, 45f);
            oceanGo.GetComponent<MeshRenderer>().sharedMaterial = matOcean;
            Object.DestroyImmediate(oceanGo.GetComponent<Collider>());

            var islandGo = GameObject.CreatePrimitive(PrimitiveType.Cube);
            islandGo.name = "HarborIsland";
            islandGo.transform.SetParent(circuitRoot.transform, false);
            islandGo.transform.position = new Vector3(6f, -1.6f, -4f);
            islandGo.transform.localScale = new Vector3(155f, 2.8f, 128f);
            islandGo.GetComponent<MeshRenderer>().sharedMaterial = matIsland;

            var trackGo = new GameObject("TrackSpline");
            trackGo.transform.SetParent(circuitRoot.transform, false);
            trackGo.transform.position = new Vector3(0f, 0.08f, 0f);
            var trackBuilder = trackGo.AddComponent<TrackSplineBuilder>();
            trackBuilder.RebuildTrack();

            // 3. Vehicles (PlayerCar + Rivals)
            var vehiclesRoot = new GameObject("Vehicles");

            var playerGo = new GameObject("PlayerCar");
            playerGo.tag = "Player";
            playerGo.transform.SetParent(vehiclesRoot.transform, false);
            playerGo.transform.position = new Vector3(-2.5f, 0.55f, -34f);
            playerGo.transform.rotation = Quaternion.Euler(0f, -90f, 0f);
            var playerRb = playerGo.AddComponent<Rigidbody>();
            playerRb.mass = 1100f;
            playerRb.linearDamping = 0.25f;
            playerRb.angularDamping = 2.5f;
            playerRb.constraints = RigidbodyConstraints.FreezeRotationX | RigidbodyConstraints.FreezeRotationZ;
            var playerCol = playerGo.AddComponent<BoxCollider>();
            playerCol.center = new Vector3(0f, 0.55f, 0f);
            playerCol.size = new Vector3(1.9f, 1.0f, 4.1f);
            BuildStylizedCarVisuals(playerGo.transform, matPlayer, matCabin, matWheel);

            // 4. Main Camera with ChaseCameraFollow
            var camGo = new GameObject("Main Camera");
            camGo.tag = "MainCamera";
            camGo.transform.position = new Vector3(8.5f, 4.4f, -34f);
            camGo.transform.rotation = Quaternion.Euler(16f, -90f, 0f);
            var cam = camGo.AddComponent<Camera>();
            cam.fieldOfView = 62f;
            cam.clearFlags = CameraClearFlags.Skybox;
            cam.nearClipPlane = 0.3f;
            cam.farClipPlane = 800f;
            camGo.AddComponent<AudioListener>();
            var chase = camGo.AddComponent<ChaseCameraFollow>();
            chase.target = playerGo.transform;

            var playerCtrl = playerGo.AddComponent<ArcadeCarController>();
            playerCtrl.handling = handling;
            playerCtrl.chaseCamera = cam;

            var bridge = playerGo.AddComponent<MiseMaker.MiseBridge>();
            bridge.playerTransform = playerGo.transform;

            // Rivals
            var rivalsRoot = new GameObject("Rivals");
            rivalsRoot.transform.SetParent(vehiclesRoot.transform, false);

            CreateRivalCar("RivalCar_01", rivalsRoot.transform, new Vector3(-20f, 0.55f, -31.5f), Quaternion.Euler(0f, -80f, 0f), trackBuilder, 31f, matRival, matCabin, matWheel);
            CreateRivalCar("RivalCar_02", rivalsRoot.transform, new Vector3(-46f, 1.55f, 2f), Quaternion.Euler(0f, 14f, 0f), trackBuilder, 28f, matRival, matCabin, matWheel);

            // 5. Landmarks (Start/Finish Gantry, Grandstand, Pit Garage)
            var landmarksRoot = new GameObject("Landmarks");
            landmarksRoot.transform.SetParent(circuitRoot.transform, false);

            var gantryGo = new GameObject("StartFinishGantry");
            gantryGo.transform.SetParent(landmarksRoot.transform, false);
            gantryGo.transform.position = new Vector3(0f, 0f, -34f);
            gantryGo.transform.rotation = Quaternion.Euler(0f, 90f, 0f);
            CreateChildPrimitive("LeftPillar", gantryGo.transform, PrimitiveType.Cube, new Vector3(-7.5f, 3.6f, 0f), new Vector3(0.9f, 7.2f, 0.9f), matStructure, true);
            CreateChildPrimitive("RightPillar", gantryGo.transform, PrimitiveType.Cube, new Vector3(7.5f, 3.6f, 0f), new Vector3(0.9f, 7.2f, 0.9f), matStructure, true);
            CreateChildPrimitive("TopCrossbar", gantryGo.transform, PrimitiveType.Cube, new Vector3(0f, 7.1f, 0f), new Vector3(16.2f, 1.2f, 1.3f), matRoof, false);
            CreateChildPrimitive("LightStrip", gantryGo.transform, PrimitiveType.Cube, new Vector3(0f, 6.45f, 0f), new Vector3(11.0f, 0.35f, 1.4f), matBoost, false);

            var standGo = new GameObject("HarborGrandstand");
            standGo.transform.SetParent(landmarksRoot.transform, false);
            standGo.transform.position = new Vector3(2f, 0f, -45.5f);
            CreateChildPrimitive("Tier1", standGo.transform, PrimitiveType.Cube, new Vector3(0f, 1.2f, 0f), new Vector3(16f, 2.4f, 5.5f), matStructure, true);
            CreateChildPrimitive("Tier2", standGo.transform, PrimitiveType.Cube, new Vector3(0f, 3.2f, -1.6f), new Vector3(16f, 2.2f, 3.2f), matStructure, true);
            CreateChildPrimitive("Canopy", standGo.transform, PrimitiveType.Cube, new Vector3(0f, 6.2f, -0.4f), new Vector3(16.8f, 0.55f, 6.8f), matRoof, false);

            var pitGo = new GameObject("PitLaneGarage");
            pitGo.transform.SetParent(landmarksRoot.transform, false);
            pitGo.transform.position = new Vector3(-16f, 0f, -44.5f);
            CreateChildPrimitive("GarageBody", pitGo.transform, PrimitiveType.Cube, new Vector3(0f, 2.4f, 0f), new Vector3(12f, 4.8f, 6f), matStructure, true);
            CreateChildPrimitive("GarageRoof", pitGo.transform, PrimitiveType.Cube, new Vector3(0f, 5.0f, 0f), new Vector3(12.6f, 0.5f, 6.6f), matRoof, false);

            // 6. Quay Hairpin Barriers
            var barriersRoot = new GameObject("Barriers");
            barriersRoot.transform.SetParent(circuitRoot.transform, false);
            CreateBarrier("QuayHairpin_OuterWall", barriersRoot.transform, new Vector3(58.5f, 0.9f, 14.5f), Quaternion.Euler(0f, -72f, 0f), new Vector3(9.5f, 1.4f, 1.2f), matBarrierRed);
            CreateBarrier("QuayHairpin_ExitWall", barriersRoot.transform, new Vector3(51.0f, 0.9f, 0.5f), Quaternion.Euler(0f, -35f, 0f), new Vector3(9.5f, 1.4f, 1.2f), matBarrierWhite);

            // 7. Working Boost Pads (with BoostPadTrigger!)
            var padsRoot = new GameObject("BoostPads");
            padsRoot.transform.SetParent(circuitRoot.transform, false);
            CreateBoostPad("BoostPad_NorthCauseway", padsRoot.transform, new Vector3(-18f, 1.72f, 36f), Quaternion.Euler(0f, 86f, 0f), new Vector3(4.2f, 0.25f, 7.5f), matBoost);
            CreateBoostPad("BoostPad_CliffChicane", padsRoot.transform, new Vector3(18f, 0.30f, -4f), Quaternion.Euler(0f, 140f, 0f), new Vector3(4.0f, 0.25f, 6.8f), matBoost);

            // 8. Props (Apex Cones & Coastal Pines)
            var propsRoot = new GameObject("Props");
            propsRoot.transform.SetParent(circuitRoot.transform, false);
            CreateCone("ApexCone_01", propsRoot.transform, new Vector3(36f, 0.5f, 22f), matCone);
            CreateCone("ApexCone_02", propsRoot.transform, new Vector3(33f, 0.5f, 20f), matCone);
            CreatePineTree("CliffPine_01", propsRoot.transform, new Vector3(-36f, 1.0f, 28f), matTrunk, matFoliage);
            CreatePineTree("CliffPine_02", propsRoot.transform, new Vector3(-44f, 1.0f, 20f), matTrunk, matFoliage);

            EditorSceneManager.SaveScene(scene, ScenePath);
            AssetDatabase.SaveAssets();
            Debug.Log("[Driftline] Built and saved playable CoastalCircuit.unity!");
        }

        private static Material CreateOrLoadMat(string fileName, Color color, float smoothness, Color? emission = null)
        {
            string path = $"{MatDir}/{fileName}";
            var existing = AssetDatabase.LoadAssetAtPath<Material>(path);
            if (existing != null) return existing;
            Shader shader = Shader.Find("Standard") ?? Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Diffuse");
            var mat = new Material(shader) { color = color };
            if (mat.HasProperty("_Glossiness")) mat.SetFloat("_Glossiness", smoothness);
            if (emission.HasValue && mat.HasProperty("_EmissionColor"))
            {
                mat.EnableKeyword("_EMISSION");
                mat.SetColor("_EmissionColor", emission.Value);
            }
            AssetDatabase.CreateAsset(mat, path);
            return mat;
        }

        private static void BuildStylizedCarVisuals(Transform parent, Material bodyMat, Material cabinMat, Material wheelMat)
        {
            CreateChildPrimitive("Chassis", parent, PrimitiveType.Cube, new Vector3(0f, 0.48f, 0f), new Vector3(1.85f, 0.56f, 4.1f), bodyMat, false);
            CreateChildPrimitive("Cabin", parent, PrimitiveType.Cube, new Vector3(0f, 0.92f, -0.25f), new Vector3(1.48f, 0.45f, 1.95f), cabinMat, false);
            CreateChildPrimitive("Spoiler", parent, PrimitiveType.Cube, new Vector3(0f, 0.95f, -1.85f), new Vector3(1.80f, 0.14f, 0.42f), bodyMat, false);
            Vector3[] wheelOffsets = {
                new Vector3(-0.92f, 0.34f, 1.28f),
                new Vector3(0.92f, 0.34f, 1.28f),
                new Vector3(-0.92f, 0.34f, -1.28f),
                new Vector3(0.92f, 0.34f, -1.28f),
            };
            for (int i = 0; i < wheelOffsets.Length; i++)
            {
                var w = CreateChildPrimitive($"Wheel_{i + 1}", parent, PrimitiveType.Cylinder, wheelOffsets[i], new Vector3(0.68f, 0.22f, 0.68f), wheelMat, false);
                w.transform.localRotation = Quaternion.Euler(0f, 0f, 90f);
            }
        }

        private static void CreateRivalCar(string name, Transform parent, Vector3 pos, Quaternion rot, TrackSplineBuilder track, float speed, Material bodyMat, Material cabinMat, Material wheelMat)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            go.transform.SetPositionAndRotation(pos, rot);
            var col = go.AddComponent<BoxCollider>();
            col.center = new Vector3(0f, 0.55f, 0f);
            col.size = new Vector3(1.9f, 1.0f, 4.1f);
            BuildStylizedCarVisuals(go.transform, bodyMat, cabinMat, wheelMat);
            var ai = go.AddComponent<RivalCarAI>();
            ai.trackBuilder = track;
            ai.cruiseSpeedMs = speed;
        }

        private static void CreateBarrier(string name, Transform parent, Vector3 pos, Quaternion rot, Vector3 size, Material mat)
        {
            var go = GameObject.CreatePrimitive(PrimitiveType.Cube);
            go.name = name;
            go.transform.SetParent(parent, false);
            go.transform.SetPositionAndRotation(pos, rot);
            go.transform.localScale = size;
            go.GetComponent<MeshRenderer>().sharedMaterial = mat;
        }

        private static void CreateBoostPad(string name, Transform parent, Vector3 pos, Quaternion rot, Vector3 size, Material mat)
        {
            var go = GameObject.CreatePrimitive(PrimitiveType.Cube);
            go.name = name;
            go.transform.SetParent(parent, false);
            go.transform.SetPositionAndRotation(pos, rot);
            go.transform.localScale = size;
            go.GetComponent<MeshRenderer>().sharedMaterial = mat;
            var box = go.GetComponent<BoxCollider>();
            box.isTrigger = true;
            box.size = new Vector3(1f, 6f, 1f);
            go.AddComponent<BoostPadTrigger>();
        }

        private static void CreateCone(string name, Transform parent, Vector3 pos, Material mat)
        {
            var go = GameObject.CreatePrimitive(PrimitiveType.Cylinder);
            go.name = name;
            go.transform.SetParent(parent, false);
            go.transform.position = pos;
            go.transform.localScale = new Vector3(0.65f, 0.55f, 0.65f);
            go.GetComponent<MeshRenderer>().sharedMaterial = mat;
        }

        private static void CreatePineTree(string name, Transform parent, Vector3 pos, Material trunkMat, Material foliageMat)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            go.transform.position = pos;
            CreateChildPrimitive("Trunk", go.transform, PrimitiveType.Cylinder, new Vector3(0f, 1.6f, 0f), new Vector3(0.55f, 1.6f, 0.55f), trunkMat, true);
            CreateChildPrimitive("FoliageLow", go.transform, PrimitiveType.Cylinder, new Vector3(0f, 4.2f, 0f), new Vector3(3.4f, 1.4f, 3.4f), foliageMat, false);
            CreateChildPrimitive("FoliageTop", go.transform, PrimitiveType.Sphere, new Vector3(0f, 6.2f, 0f), new Vector3(2.4f, 2.8f, 2.4f), foliageMat, false);
        }

        private static GameObject CreateChildPrimitive(string name, Transform parent, PrimitiveType type, Vector3 localPos, Vector3 localScale, Material mat, bool keepCollider)
        {
            var go = GameObject.CreatePrimitive(type);
            go.name = name;
            go.transform.SetParent(parent, false);
            go.transform.localPosition = localPos;
            go.transform.localScale = localScale;
            go.GetComponent<MeshRenderer>().sharedMaterial = mat;
            if (!keepCollider)
            {
                var c = go.GetComponent<Collider>();
                if (c != null) Object.DestroyImmediate(c);
            }
            return go;
        }
    }
}
#endif
