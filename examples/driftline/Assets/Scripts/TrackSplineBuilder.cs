using System.Collections.Generic;
using System.IO;
using UnityEngine;
#if UNITY_EDITOR
using UnityEditor;
#endif

namespace Driftline
{
    /// <summary>
    /// Reads Assets/StreamingAssets/Tracks/coastal_circuit.track.json (edited in Mise Maker's
    /// Track Designer custom tab) and builds the drivable 3D road ribbon mesh & collider.
    /// Runs in Edit Mode and Play Mode so the circuit is always visible and immediately drivable.
    /// </summary>
    [ExecuteAlways]
    [RequireComponent(typeof(MeshFilter), typeof(MeshRenderer), typeof(MeshCollider))]
    public sealed class TrackSplineBuilder : MonoBehaviour
    {
        public string trackRelativePath = "Tracks/coastal_circuit.track.json";
        [Range(4, 24)] public int samplesPerSegment = 12;

        public TrackDefinitionData LoadedTrack { get; private set; }
        public List<Vector3> CenterlinePoints { get; } = new List<Vector3>();

        private void OnEnable()
        {
            RebuildTrack();
        }

        public void RebuildTrack()
        {
            string fullPath = Path.Combine(Application.streamingAssetsPath, trackRelativePath);
            if (!File.Exists(fullPath))
            {
                Debug.LogWarning($"[Driftline] Track file not found at {fullPath}");
                return;
            }

            string rawJson = File.ReadAllText(fullPath);
            LoadedTrack = JsonUtility.FromJson<TrackDefinitionData>(rawJson);
            if (LoadedTrack == null || LoadedTrack.waypoints == null || LoadedTrack.waypoints.Count < 3)
            {
                Debug.LogWarning("[Driftline] Track JSON requires at least 3 waypoints.");
                return;
            }

            EnsureRoadMaterial();
            BuildRoadMesh(LoadedTrack);
        }

        // @mise-floor
        private void EnsureRoadMaterial()
        {
            var mr = GetComponent<MeshRenderer>();
            if (mr == null) return;
            if (mr.sharedMaterial != null && mr.sharedMaterial.name == "DriftlineAsphaltMat") return;

            Shader shader = Shader.Find("Standard") ?? Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Diffuse");
            if (shader == null) return;
            var mat = new Material(shader)
            {
                name = "DriftlineAsphaltMat",
                color = new Color(0.20f, 0.22f, 0.27f, 1f),
            };
            if (mat.HasProperty("_Glossiness")) mat.SetFloat("_Glossiness", 0.22f);

            // Procedural subtle asphalt grain + crisp white edge/center markings
            var tex = new Texture2D(64, 64, TextureFormat.RGBA32, true);
            for (int y = 0; y < 64; y++)
            {
                for (int x = 0; x < 64; x++)
                {
                    bool edgeCurb = x < 3 || x >= 61;
                    bool edgeLine = x == 4 || x == 59;
                    bool centerDash = (x == 31 || x == 32) && (y % 16 < 9);
                    Color c;
                    if (edgeCurb)
                    {
                        c = (y % 16 < 8) ? new Color(0.86f, 0.22f, 0.22f, 1f) : new Color(0.95f, 0.94f, 0.90f, 1f);
                    }
                    else if (edgeLine)
                    {
                        c = new Color(0.92f, 0.92f, 0.90f, 1f);
                    }
                    else if (centerDash)
                    {
                        c = new Color(0.96f, 0.78f, 0.22f, 1f);
                    }
                    else
                    {
                        float grain = (((x * 37 + y * 17) & 7) - 3.5f) * 0.008f;
                        c = new Color(0.18f + grain, 0.20f + grain, 0.24f + grain, 1f);
                    }
                    tex.SetPixel(x, y, c);
                }
            }
            tex.wrapMode = TextureWrapMode.Repeat;
            tex.filterMode = FilterMode.Bilinear;
            tex.Apply();
            mat.mainTexture = tex;
            mr.sharedMaterial = mat;
        }

        // @mise-floor
        private void BuildRoadMesh(TrackDefinitionData track)
        {
            var wps = track.waypoints;
            int n = wps.Count;
            CenterlinePoints.Clear();

            var widths = new List<float>(n * samplesPerSegment);
            var bankings = new List<float>(n * samplesPerSegment);

            for (int i = 0; i < n; i++)
            {
                Vector3 p0 = wps[(i - 1 + n) % n].Position;
                Vector3 p1 = wps[i].Position;
                Vector3 p2 = wps[(i + 1) % n].Position;
                Vector3 p3 = wps[(i + 2) % n].Position;
                float w1 = Mathf.Max(6f, wps[i].width > 0f ? wps[i].width : track.defaultWidth);
                float w2 = Mathf.Max(6f, wps[(i + 1) % n].width > 0f ? wps[(i + 1) % n].width : track.defaultWidth);
                float b1 = wps[i].bankingDeg;
                float b2 = wps[(i + 1) % n].bankingDeg;

                for (int s = 0; s < samplesPerSegment; s++)
                {
                    float t = s / (float)samplesPerSegment;
                    CenterlinePoints.Add(CatmullRom(p0, p1, p2, p3, t));
                    widths.Add(Mathf.Lerp(w1, w2, t));
                    bankings.Add(Mathf.Lerp(b1, b2, t));
                }
            }

            int count = CenterlinePoints.Count;
            var verts = new Vector3[count * 2];
            var uvs = new Vector2[count * 2];
            var tris = new int[count * 6];
            float distAccum = 0f;

            for (int i = 0; i < count; i++)
            {
                Vector3 cur = CenterlinePoints[i];
                Vector3 next = CenterlinePoints[(i + 1) % count];
                Vector3 prev = CenterlinePoints[(i - 1 + count) % count];
                if (i > 0) distAccum += Vector3.Distance(prev, cur);

                Vector3 forward = (next - prev).normalized;
                if (forward.sqrMagnitude < 0.0001f) forward = Vector3.forward;
                Vector3 right = Vector3.Cross(Vector3.up, forward).normalized;
                Quaternion bankRot = Quaternion.AngleAxis(bankings[i], forward);
                Vector3 bankedRight = bankRot * right;

                float halfW = widths[i] * 0.5f;
                verts[i * 2] = cur - bankedRight * halfW;
                verts[i * 2 + 1] = cur + bankedRight * halfW;
                uvs[i * 2] = new Vector2(0f, distAccum * 0.08f);
                uvs[i * 2 + 1] = new Vector2(1f, distAccum * 0.08f);

                int nextIdx = (i + 1) % count;
                int tBase = i * 6;
                tris[tBase] = i * 2;
                tris[tBase + 1] = nextIdx * 2;
                tris[tBase + 2] = i * 2 + 1;

                tris[tBase + 3] = i * 2 + 1;
                tris[tBase + 4] = nextIdx * 2;
                tris[tBase + 5] = nextIdx * 2 + 1;
            }

            var mesh = new Mesh { name = $"{track.id}_RoadMesh" };
            mesh.vertices = verts;
            mesh.uv = uvs;
            mesh.triangles = tris;
            mesh.RecalculateNormals();
            mesh.RecalculateBounds();

            GetComponent<MeshFilter>().sharedMesh = mesh;
            var col = GetComponent<MeshCollider>();
            if (col != null)
            {
                col.sharedMesh = null;
                col.sharedMesh = mesh;
            }
        }

        private static Vector3 CatmullRom(Vector3 p0, Vector3 p1, Vector3 p2, Vector3 p3, float t)
        {
            float t2 = t * t;
            float t3 = t2 * t;
            return 0.5f * (
                (2f * p1) +
                (-p0 + p2) * t +
                (2f * p0 - 5f * p1 + 4f * p2 - p3) * t2 +
                (-p0 + 3f * p1 - 3f * p2 + p3) * t3
            );
        }

#if UNITY_EDITOR
        [MenuItem("Mise Maker/Rebuild Track From JSON")]
        public static void RebuildTrackMenu()
        {
            var builder = Object.FindFirstObjectByType<TrackSplineBuilder>();
            if (builder == null)
            {
                Debug.LogWarning("[Driftline] No TrackSplineBuilder found in active scene.");
                return;
            }
            builder.RebuildTrack();
            Debug.Log("[Driftline] Rebuilt 3D road mesh from coastal_circuit.track.json");
        }
#endif
    }
}
