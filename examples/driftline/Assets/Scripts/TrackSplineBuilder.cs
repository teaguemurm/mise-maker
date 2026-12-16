using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;
#if UNITY_EDITOR
using UnityEditor;
#endif

namespace Driftline
{
    public struct TrackSample
    {
        public Vector3 Position;
        public Vector3 Forward;
        public Vector3 Right;
        public Vector3 Up;
        public float Width;
        public float BankingDeg;
        public float Distance;
        public int SampleIndex;
    }

    public struct TrackProjection
    {
        public Vector3 RoadPoint;
        public Vector3 CenterPoint;
        public Vector3 Forward;
        public Vector3 Right;
        public Vector3 Up;
        public float LateralOffset;
        public float HalfWidth;
        public float DistanceAlongTrack;
        public float NormalizedProgress;
        public int SampleIndex;
    }

    public struct TrackBoostZone
    {
        public float Distance;
        public float HalfLength;
        public float HalfWidth;
    }

    /// <summary>
    /// Reads Assets/StreamingAssets/Tracks/coastal_circuit.track.json (edited in Mise Maker's
    /// Track Designer custom tab) and builds:
    /// - Centripetal Catmull-Rom 3D extruded road deck + side viaduct skirts + red/white guardrails
    /// - Glowing spline-aligned Boost Pads at every waypoint with isBoostPad = true
    /// - Fast runtime spline query API (SampleAtDistance / ProjectPointToTrack) for smooth physics, AI & lap tracking.
    /// </summary>
    [ExecuteAlways]
    [RequireComponent(typeof(MeshFilter), typeof(MeshRenderer), typeof(MeshCollider))]
    public sealed class TrackSplineBuilder : MonoBehaviour
    {
        public string trackRelativePath = "Tracks/coastal_circuit.track.json";
        [Range(8, 32)] public int samplesPerSegment = 20;
        public float deckSkirtDepth = 3.6f;
        public float guardrailHeight = 0.62f;

        public TrackDefinitionData LoadedTrack { get; private set; }
        public List<Vector3> CenterlinePoints { get; } = new List<Vector3>();
        public List<TrackBoostZone> BoostZones { get; } = new List<TrackBoostZone>();
        public float TotalLength { get; private set; }
        public int SampleCount => _samples.Count;

        private readonly List<TrackSample> _samples = new List<TrackSample>(256);
        private DateTime _lastJsonWriteUtc;
        private float _watchTimer;

        private void OnEnable()
        {
            RebuildTrack();
        }

        private void Update()
        {
            // Hot-reload if user edits & saves coastal_circuit.track.json in Mise Maker's Track Designer
            _watchTimer += Application.isPlaying ? Time.unscaledDeltaTime : 0.05f;
            if (_watchTimer < 0.8f) return;
            _watchTimer = 0f;
            string fullPath = Path.Combine(Application.streamingAssetsPath, trackRelativePath);
            if (!File.Exists(fullPath)) return;
            DateTime wt = File.GetLastWriteTimeUtc(fullPath);
            if (wt > _lastJsonWriteUtc)
            {
                RebuildTrack();
            }
        }

        public void RebuildTrack()
        {
            string fullPath = Path.Combine(Application.streamingAssetsPath, trackRelativePath);
            if (!File.Exists(fullPath))
            {
                Debug.LogWarning($"[Driftline] Track file not found at {fullPath}");
                return;
            }

            _lastJsonWriteUtc = File.GetLastWriteTimeUtc(fullPath);
            string rawJson = File.ReadAllText(fullPath);
            LoadedTrack = JsonUtility.FromJson<TrackDefinitionData>(rawJson);
            if (LoadedTrack == null || LoadedTrack.waypoints == null || LoadedTrack.waypoints.Count < 3)
            {
                Debug.LogWarning("[Driftline] Track JSON requires at least 3 waypoints.");
                return;
            }

            BuildSplineSamples(LoadedTrack);
            EnsureTrackMaterials();
            BuildExtrudedDeckAndRails(LoadedTrack);
            BuildBoostPadDecals();
#if UNITY_EDITOR
            if (!Application.isPlaying)
            {
                try
                {
                    var syncType = Type.GetType("MiseMaker.Editor.MiseSceneSync, Assembly-CSharp-Editor");
                    var exportFn = syncType?.GetMethod("ExportProceduralMeshObj", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static);
                    var mf = GetComponent<MeshFilter>();
                    var mr = GetComponent<MeshRenderer>();
                    string sceneStem = gameObject.scene.IsValid() && !string.IsNullOrWhiteSpace(gameObject.scene.name)
                        ? gameObject.scene.name
                        : "CoastalCircuit";
                    exportFn?.Invoke(null, new object[] { mf != null ? mf.sharedMesh : null, mr, sceneStem, "trackspline" });
                }
                catch { }
            }
#endif
        }

        private void BuildSplineSamples(TrackDefinitionData track)
        {
            var wps = track.waypoints;
            int n = wps.Count;
            CenterlinePoints.Clear();
            _samples.Clear();
            BoostZones.Clear();

            var rawPos = new List<Vector3>(n * samplesPerSegment);
            var rawWidth = new List<float>(n * samplesPerSegment);
            var rawBank = new List<float>(n * samplesPerSegment);
            var boostWaypointIndices = new List<(int sampleIdx, float width)>();

            for (int i = 0; i < n; i++)
            {
                Vector3 p0 = wps[(i - 1 + n) % n].Position;
                Vector3 p1 = wps[i].Position;
                Vector3 p2 = wps[(i + 1) % n].Position;
                Vector3 p3 = wps[(i + 2) % n].Position;
                float w1 = Mathf.Max(8f, wps[i].width > 0f ? wps[i].width : track.defaultWidth);
                float w2 = Mathf.Max(8f, wps[(i + 1) % n].width > 0f ? wps[(i + 1) % n].width : track.defaultWidth);
                float b1 = Mathf.Clamp(wps[i].bankingDeg, -14f, 14f);
                float b2 = Mathf.Clamp(wps[(i + 1) % n].bankingDeg, -14f, 14f);

                if (wps[i].isBoostPad)
                {
                    boostWaypointIndices.Add((rawPos.Count, w1));
                }

                for (int s = 0; s < samplesPerSegment; s++)
                {
                    float t = s / (float)samplesPerSegment;
                    Vector3 pt = CentripetalCatmullRom(p0, p1, p2, p3, t);
                    rawPos.Add(pt);
                    rawWidth.Add(Mathf.Lerp(w1, w2, t));
                    rawBank.Add(Mathf.Lerp(b1, b2, t));
                }
            }

            int count = rawPos.Count;
            float dist = 0f;
            for (int i = 0; i < count; i++)
            {
                Vector3 cur = rawPos[i];
                Vector3 prev = rawPos[(i - 1 + count) % count];
                Vector3 next = rawPos[(i + 1) % count];
                if (i > 0) dist += Vector3.Distance(prev, cur);

                Vector3 fwd = (next - prev);
                if (fwd.sqrMagnitude < 0.0001f) fwd = Vector3.forward;
                fwd.Normalize();

                Vector3 flatRight = Vector3.Cross(Vector3.up, fwd);
                if (flatRight.sqrMagnitude < 0.0001f) flatRight = Vector3.right;
                flatRight.Normalize();

                Quaternion bankRot = Quaternion.AngleAxis(rawBank[i], fwd);
                Vector3 bankedRight = (bankRot * flatRight).normalized;
                Vector3 bankedUp = Vector3.Cross(fwd, bankedRight).normalized;
                if (bankedUp.y < 0f) bankedUp = -bankedUp;

                Vector3 worldPt = transform.TransformPoint(cur);
                CenterlinePoints.Add(worldPt);
                _samples.Add(new TrackSample
                {
                    Position = cur,
                    Forward = fwd,
                    Right = bankedRight,
                    Up = bankedUp,
                    Width = rawWidth[i],
                    BankingDeg = rawBank[i],
                    Distance = dist,
                    SampleIndex = i,
                });
            }

            TotalLength = count > 1 ? dist + Vector3.Distance(rawPos[count - 1], rawPos[0]) : 1f;

            foreach (var (sIdx, w) in boostWaypointIndices)
            {
                if (sIdx >= 0 && sIdx < _samples.Count)
                {
                    BoostZones.Add(new TrackBoostZone
                    {
                        Distance = _samples[sIdx].Distance,
                        HalfLength = 4.2f,
                        HalfWidth = Mathf.Min(3.0f, w * 0.34f),
                    });
                }
            }
        }

        public TrackSample SampleAtDistance(float distance)
        {
            if (_samples.Count == 0)
            {
                return new TrackSample
                {
                    Position = transform.position,
                    Forward = Vector3.forward,
                    Right = Vector3.right,
                    Up = Vector3.up,
                    Width = 13f,
                };
            }

            float len = Mathf.Max(0.01f, TotalLength);
            float d = ((distance % len) + len) % len;
            int count = _samples.Count;

            // Binary search for segment containing distance d
            int lo = 0;
            int hi = count - 1;
            while (lo < hi)
            {
                int mid = (lo + hi + 1) >> 1;
                if (_samples[mid].Distance <= d) lo = mid;
                else hi = mid - 1;
            }

            int i0 = lo;
            int i1 = (lo + 1) % count;
            float d0 = _samples[i0].Distance;
            float d1 = i1 == 0 ? len : _samples[i1].Distance;
            float segLen = Mathf.Max(0.0001f, d1 - d0);
            float t = Mathf.Clamp01((d - d0) / segLen);

            var a = _samples[i0];
            var b = _samples[i1];
            Vector3 localPos = Vector3.Lerp(a.Position, b.Position, t);
            Vector3 fwd = Vector3.Slerp(a.Forward, b.Forward, t).normalized;
            Vector3 up = Vector3.Slerp(a.Up, b.Up, t).normalized;
            Vector3 right = Vector3.Cross(up, fwd).normalized;

            return new TrackSample
            {
                Position = transform.TransformPoint(localPos),
                Forward = transform.TransformDirection(fwd).normalized,
                Right = transform.TransformDirection(right).normalized,
                Up = transform.TransformDirection(up).normalized,
                Width = Mathf.Lerp(a.Width, b.Width, t),
                BankingDeg = Mathf.Lerp(a.BankingDeg, b.BankingDeg, t),
                Distance = d,
                SampleIndex = i0,
            };
        }

        public TrackProjection ProjectPointToTrack(Vector3 worldPos, int hintIndex = -1)
        {
            int count = _samples.Count;
            if (count == 0)
            {
                return new TrackProjection
                {
                    RoadPoint = worldPos,
                    CenterPoint = worldPos,
                    Forward = Vector3.forward,
                    Right = Vector3.right,
                    Up = Vector3.up,
                    HalfWidth = 6.5f,
                };
            }

            Vector3 localPos = transform.InverseTransformPoint(worldPos);
            int bestIdx = 0;
            float bestDistSq = float.MaxValue;

            if (hintIndex >= 0 && hintIndex < count)
            {
                int searchRadius = 16;
                for (int offset = -searchRadius; offset <= searchRadius; offset++)
                {
                    int idx = (hintIndex + offset + count) % count;
                    float sq = (localPos - _samples[idx].Position).sqrMagnitude;
                    if (sq < bestDistSq)
                    {
                        bestDistSq = sq;
                        bestIdx = idx;
                    }
                }
            }

            // Fallback full scan if far from hint or no hint
            if (hintIndex < 0 || bestDistSq > 625f)
            {
                bestDistSq = float.MaxValue;
                for (int i = 0; i < count; i++)
                {
                    float sq = (localPos - _samples[i].Position).sqrMagnitude;
                    if (sq < bestDistSq)
                    {
                        bestDistSq = sq;
                        bestIdx = i;
                    }
                }
            }

            // Refine across a neighborhood of adjacent segments so tight corners never snag at a single vertex
            float bestSegT = 0f;
            int segA = bestIdx;
            int segB = (bestIdx + 1) % count;
            float minProjSq = float.MaxValue;

            for (int segOffset = -3; segOffset <= 2; segOffset++)
            {
                int iA = (bestIdx + segOffset + count) % count;
                int iB = (iA + 1) % count;
                CheckSegment(localPos, iA, iB, ref segA, ref segB, ref bestSegT, ref minProjSq);
            }

            var sa = _samples[segA];
            var sb = _samples[segB];
            Vector3 centerLocal = Vector3.Lerp(sa.Position, sb.Position, bestSegT);
            Vector3 fwdLocal = Vector3.Slerp(sa.Forward, sb.Forward, bestSegT).normalized;
            Vector3 upLocal = Vector3.Slerp(sa.Up, sb.Up, bestSegT).normalized;
            Vector3 rightLocal = Vector3.Cross(upLocal, fwdLocal).normalized;
            float width = Mathf.Lerp(sa.Width, sb.Width, bestSegT);
            float halfW = width * 0.5f;

            // Project onto the local road plane (centerLocal, upLocal) WITHOUT discarding forward motion!
            // Removing only the normal (upLocal) component guarantees smooth travel across every curve vertex & incline.
            Vector3 delta = localPos - centerLocal;
            float lateral = Vector3.Dot(delta, rightLocal);
            float heightOffPlane = Vector3.Dot(delta, upLocal);
            Vector3 roadLocal = localPos - upLocal * heightOffPlane;

            float d0 = sa.Distance;
            float d1 = segB == 0 ? TotalLength : sb.Distance;
            float segLen = Mathf.Max(0.01f, d1 - d0);
            float fwdResidual = Mathf.Clamp(Vector3.Dot(delta, fwdLocal), -segLen, segLen);
            float distAlong = Mathf.Repeat(Mathf.Lerp(d0, d1, bestSegT) + fwdResidual, Mathf.Max(0.01f, TotalLength));
            float normProg = TotalLength > 0.01f ? Mathf.Repeat(distAlong / TotalLength, 1f) : 0f;

            return new TrackProjection
            {
                RoadPoint = transform.TransformPoint(roadLocal),
                CenterPoint = transform.TransformPoint(centerLocal),
                Forward = transform.TransformDirection(fwdLocal).normalized,
                Right = transform.TransformDirection(rightLocal).normalized,
                Up = transform.TransformDirection(upLocal).normalized,
                LateralOffset = lateral,
                HalfWidth = halfW,
                DistanceAlongTrack = distAlong,
                NormalizedProgress = normProg,
                SampleIndex = segA,
            };
        }

        private void CheckSegment(Vector3 p, int iA, int iB, ref int outA, ref int outB, ref float outT, ref float minSq)
        {
            Vector3 a = _samples[iA].Position;
            Vector3 b = _samples[iB].Position;
            Vector3 ab = b - a;
            float lenSq = ab.sqrMagnitude;
            float t = lenSq > 0.0001f ? Mathf.Clamp01(Vector3.Dot(p - a, ab) / lenSq) : 0f;
            Vector3 proj = a + ab * t;
            float sq = (p - proj).sqrMagnitude;
            if (sq < minSq)
            {
                minSq = sq;
                outA = iA;
                outB = iB;
                outT = t;
            }
        }

        public bool IsOnBoostZone(float distanceAlongTrack, float lateralOffset)
        {
            float len = Mathf.Max(0.01f, TotalLength);
            for (int i = 0; i < BoostZones.Count; i++)
            {
                var z = BoostZones[i];
                float delta = Mathf.Abs(Mathf.DeltaAngle(distanceAlongTrack / len * 360f, z.Distance / len * 360f)) / 360f * len;
                if (delta <= z.HalfLength && Mathf.Abs(lateralOffset) <= z.HalfWidth)
                {
                    return true;
                }
            }
            return false;
        }

        // @mise-floor
        private void EnsureTrackMaterials()
        {
            var mr = GetComponent<MeshRenderer>();
            if (mr == null) return;
            if (mr.sharedMaterials != null && mr.sharedMaterials.Length == 3 &&
                mr.sharedMaterials[0] != null && mr.sharedMaterials[0].name == "DriftlineAsphaltMat")
            {
                return;
            }

            Shader shader = Shader.Find("Standard") ?? Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Diffuse");
            if (shader == null) return;

            // Submesh 0: Crisp asphalt with red/white painted rumble curbs & yellow dashed centerline
            var roadMat = new Material(shader) { name = "DriftlineAsphaltMat", color = Color.white };
            if (roadMat.HasProperty("_Glossiness")) roadMat.SetFloat("_Glossiness", 0.24f);
            roadMat.mainTexture = CreateAsphaltTexture();

            // Submesh 1: Dark concrete viaduct skirt supporting elevated corners
            var skirtMat = new Material(shader) { name = "DriftlineSkirtMat", color = new Color(0.32f, 0.35f, 0.40f, 1f) };
            if (skirtMat.HasProperty("_Glossiness")) skirtMat.SetFloat("_Glossiness", 0.12f);

            // Submesh 2: Red & white safety guardrails along both track edges
            var railMat = new Material(shader) { name = "DriftlineRailMat", color = Color.white };
            if (railMat.HasProperty("_Glossiness")) railMat.SetFloat("_Glossiness", 0.35f);
            railMat.mainTexture = CreateGuardrailTexture();

            mr.sharedMaterials = new[] { roadMat, skirtMat, railMat };
        }

        // @mise-floor
        private static Texture2D CreateAsphaltTexture()
        {
            var tex = new Texture2D(128, 128, TextureFormat.RGBA32, true);
            for (int y = 0; y < 128; y++)
            {
                for (int x = 0; x < 128; x++)
                {
                    bool curb = x < 6 || x >= 122;
                    bool edgeStripe = (x >= 7 && x <= 9) || (x >= 118 && x <= 120);
                    bool centerDash = (x >= 62 && x <= 65) && (y % 32 < 18);
                    Color c;
                    if (curb)
                    {
                        c = (y % 32 < 16) ? new Color(0.88f, 0.20f, 0.22f, 1f) : new Color(0.95f, 0.94f, 0.90f, 1f);
                    }
                    else if (edgeStripe)
                    {
                        c = new Color(0.92f, 0.92f, 0.90f, 1f);
                    }
                    else if (centerDash)
                    {
                        c = new Color(0.96f, 0.78f, 0.20f, 1f);
                    }
                    else
                    {
                        float grain = (((x * 37 + y * 19 + (x ^ y) * 7) & 15) - 7.5f) * 0.0045f;
                        c = new Color(0.17f + grain, 0.19f + grain, 0.23f + grain, 1f);
                    }
                    tex.SetPixel(x, y, c);
                }
            }
            tex.wrapMode = TextureWrapMode.Repeat;
            tex.filterMode = FilterMode.Bilinear;
            tex.anisoLevel = 8;
            tex.Apply();
            return tex;
        }

        // @mise-floor
        private static Texture2D CreateGuardrailTexture()
        {
            var tex = new Texture2D(64, 16, TextureFormat.RGBA32, true);
            for (int y = 0; y < 16; y++)
            {
                for (int x = 0; x < 64; x++)
                {
                    bool topBar = y >= 10;
                    bool redStripe = ((x / 16) % 2) == 0;
                    Color c = topBar
                        ? (redStripe ? new Color(0.88f, 0.22f, 0.22f, 1f) : new Color(0.94f, 0.93f, 0.89f, 1f))
                        : new Color(0.28f, 0.31f, 0.36f, 1f);
                    tex.SetPixel(x, y, c);
                }
            }
            tex.wrapMode = TextureWrapMode.Repeat;
            tex.filterMode = FilterMode.Bilinear;
            tex.Apply();
            return tex;
        }

        // @mise-floor
        private void BuildExtrudedDeckAndRails(TrackDefinitionData track)
        {
            int count = _samples.Count;
            if (count < 3) return;

            var verts = new List<Vector3>(count * 12);
            var uvs = new List<Vector2>(count * 12);
            var roadTris = new List<int>(count * 6);
            var skirtTris = new List<int>(count * 12);
            var railTris = new List<int>(count * 24);

            // 1. Road top surface (2 verts per ring)
            int roadBase = verts.Count;
            for (int i = 0; i < count; i++)
            {
                var s = _samples[i];
                float hw = s.Width * 0.5f;
                verts.Add(s.Position - s.Right * hw);
                verts.Add(s.Position + s.Right * hw);
                float vCoord = s.Distance * 0.08f;
                uvs.Add(new Vector2(0f, vCoord));
                uvs.Add(new Vector2(1f, vCoord));
            }
            for (int i = 0; i < count; i++)
            {
                int next = (i + 1) % count;
                int a = roadBase + i * 2;
                int b = roadBase + i * 2 + 1;
                int c = roadBase + next * 2;
                int d = roadBase + next * 2 + 1;
                roadTris.Add(a); roadTris.Add(c); roadTris.Add(b);
                roadTris.Add(b); roadTris.Add(c); roadTris.Add(d);
            }

            // 2. Left & Right concrete viaduct side skirts (4 verts per ring)
            int skirtBase = verts.Count;
            for (int i = 0; i < count; i++)
            {
                var s = _samples[i];
                float hw = s.Width * 0.5f;
                Vector3 leftTop = s.Position - s.Right * hw;
                Vector3 rightTop = s.Position + s.Right * hw;
                Vector3 leftBot = leftTop + Vector3.down * deckSkirtDepth;
                Vector3 rightBot = rightTop + Vector3.down * deckSkirtDepth;
                float uCoord = s.Distance * 0.1f;

                verts.Add(leftTop); uvs.Add(new Vector2(uCoord, 1f));
                verts.Add(leftBot); uvs.Add(new Vector2(uCoord, 0f));
                verts.Add(rightTop); uvs.Add(new Vector2(uCoord, 1f));
                verts.Add(rightBot); uvs.Add(new Vector2(uCoord, 0f));
            }
            for (int i = 0; i < count; i++)
            {
                int next = (i + 1) % count;
                int lt0 = skirtBase + i * 4 + 0;
                int lb0 = skirtBase + i * 4 + 1;
                int rt0 = skirtBase + i * 4 + 2;
                int rb0 = skirtBase + i * 4 + 3;
                int lt1 = skirtBase + next * 4 + 0;
                int lb1 = skirtBase + next * 4 + 1;
                int rt1 = skirtBase + next * 4 + 2;
                int rb1 = skirtBase + next * 4 + 3;
                // Left outer face
                skirtTris.Add(lt0); skirtTris.Add(lb0); skirtTris.Add(lt1);
                skirtTris.Add(lt1); skirtTris.Add(lb0); skirtTris.Add(lb1);
                // Right outer face
                skirtTris.Add(rt0); skirtTris.Add(rt1); skirtTris.Add(rb0);
                skirtTris.Add(rb0); skirtTris.Add(rt1); skirtTris.Add(rb1);
            }

            // 3. Left & Right visible red/white guardrails (inner + outer faces so visible from both sides)
            int railBase = verts.Count;
            for (int i = 0; i < count; i++)
            {
                var s = _samples[i];
                float hw = s.Width * 0.5f + 0.12f;
                Vector3 lBot = s.Position - s.Right * hw;
                Vector3 lTop = lBot + s.Up * guardrailHeight;
                Vector3 rBot = s.Position + s.Right * hw;
                Vector3 rTop = rBot + s.Up * guardrailHeight;
                float uCoord = s.Distance * 0.16f;

                verts.Add(lBot); uvs.Add(new Vector2(uCoord, 0f));
                verts.Add(lTop); uvs.Add(new Vector2(uCoord, 1f));
                verts.Add(rBot); uvs.Add(new Vector2(uCoord, 0f));
                verts.Add(rTop); uvs.Add(new Vector2(uCoord, 1f));
            }
            for (int i = 0; i < count; i++)
            {
                int next = (i + 1) % count;
                int lb0 = railBase + i * 4 + 0;
                int lt0 = railBase + i * 4 + 1;
                int rb0 = railBase + i * 4 + 2;
                int rt0 = railBase + i * 4 + 3;
                int lb1 = railBase + next * 4 + 0;
                int lt1 = railBase + next * 4 + 1;
                int rb1 = railBase + next * 4 + 2;
                int rt1 = railBase + next * 4 + 3;

                // Left rail (both sides)
                railTris.Add(lb0); railTris.Add(lb1); railTris.Add(lt0);
                railTris.Add(lt0); railTris.Add(lb1); railTris.Add(lt1);
                railTris.Add(lb0); railTris.Add(lt0); railTris.Add(lb1);
                railTris.Add(lt0); railTris.Add(lt1); railTris.Add(lb1);
                // Right rail (both sides)
                railTris.Add(rb0); railTris.Add(rt0); railTris.Add(rb1);
                railTris.Add(rt0); railTris.Add(rt1); railTris.Add(rb1);
                railTris.Add(rb0); railTris.Add(rb1); railTris.Add(rt0);
                railTris.Add(rt0); railTris.Add(rb1); railTris.Add(rt1);
            }

            var mesh = new Mesh { name = $"{track.id}_RoadMesh" };
            mesh.subMeshCount = 3;
            mesh.SetVertices(verts);
            mesh.SetUVs(0, uvs);
            mesh.SetTriangles(roadTris, 0);
            mesh.SetTriangles(skirtTris, 1);
            mesh.SetTriangles(railTris, 2);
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

        // @mise-decor
        private void BuildBoostPadDecals()
        {
            // Keep generated spline decals cleanly under a single child container
            const string holderName = "_SplineDecals";
            Transform existing = transform.Find(holderName);
            if (existing != null)
            {
                if (Application.isPlaying) Destroy(existing.gameObject);
                else DestroyImmediate(existing.gameObject);
            }

            var holder = new GameObject(holderName);
            holder.transform.SetParent(transform, false);

            Shader shader = Shader.Find("Standard") ?? Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("Diffuse");
            if (shader == null) return;

            // Checkered Start/Finish line flush at distance 0
            var startSample = SampleAtDistance(0f);
            var startMat = new Material(shader) { name = "StartLineCheckeredMat", color = Color.white };
            startMat.mainTexture = CreateCheckeredTexture();
            CreateTrackQuad("StartFinishLine", holder.transform, startSample, startSample.Width - 0.8f, 2.4f, startMat);

            // Glowing chevron Boost Pads at every isBoostPad waypoint
            var chevronTex = CreateChevronTexture();
            var boostMat = new Material(shader)
            {
                name = "BoostChevronMat",
                color = Color.white,
            };
            boostMat.mainTexture = chevronTex;
            if (boostMat.HasProperty("_EmissionColor"))
            {
                boostMat.EnableKeyword("_EMISSION");
                boostMat.SetColor("_EmissionColor", new Color(0.95f, 0.72f, 0.12f, 1f));
                if (boostMat.HasProperty("_EmissionMap"))
                {
                    boostMat.SetTexture("_EmissionMap", chevronTex);
                }
            }

            for (int i = 0; i < BoostZones.Count; i++)
            {
                var z = BoostZones[i];
                var s = SampleAtDistance(z.Distance);
                CreateTrackQuad($"BoostPadDecal_{i + 1}", holder.transform, s, z.HalfWidth * 2f, z.HalfLength * 2f, boostMat);
            }
        }

        // @mise-decor
        private static void CreateTrackQuad(string name, Transform parent, TrackSample sample, float width, float length, Material mat)
        {
            var go = GameObject.CreatePrimitive(PrimitiveType.Quad);
            go.name = name;
            go.transform.SetParent(parent, false);
            go.transform.position = sample.Position + sample.Up * 0.045f;
            go.transform.rotation = Quaternion.LookRotation(-sample.Up, sample.Forward);
            go.transform.localScale = new Vector3(width, length, 1f);
            var col = go.GetComponent<Collider>();
            if (col != null)
            {
                if (Application.isPlaying) Destroy(col);
                else DestroyImmediate(col);
            }
            go.GetComponent<MeshRenderer>().sharedMaterial = mat;
        }

        // @mise-decor
        private static Texture2D CreateCheckeredTexture()
        {
            var tex = new Texture2D(64, 16, TextureFormat.RGBA32, true);
            for (int y = 0; y < 16; y++)
            {
                for (int x = 0; x < 64; x++)
                {
                    bool white = (((x / 8) + (y / 8)) % 2) == 0;
                    tex.SetPixel(x, y, white ? new Color(0.96f, 0.96f, 0.94f, 1f) : new Color(0.08f, 0.09f, 0.11f, 1f));
                }
            }
            tex.filterMode = FilterMode.Point;
            tex.Apply();
            return tex;
        }

        // @mise-decor
        private static Texture2D CreateChevronTexture()
        {
            var tex = new Texture2D(64, 64, TextureFormat.RGBA32, true);
            for (int y = 0; y < 64; y++)
            {
                for (int x = 0; x < 64; x++)
                {
                    float dx = Mathf.Abs(x - 31.5f);
                    float band = Mathf.Repeat(y + dx * 0.75f, 22f);
                    bool chevron = band < 10f && dx < 26f;
                    bool border = x < 4 || x >= 60;
                    Color c = border
                        ? new Color(1f, 0.92f, 0.45f, 1f)
                        : chevron
                            ? new Color(1f, 0.85f, 0.16f, 1f)
                            : new Color(0.22f, 0.18f, 0.08f, 1f);
                    tex.SetPixel(x, y, c);
                }
            }
            tex.wrapMode = TextureWrapMode.Repeat;
            tex.filterMode = FilterMode.Bilinear;
            tex.Apply();
            return tex;
        }

        private static Vector3 CentripetalCatmullRom(Vector3 p0, Vector3 p1, Vector3 p2, Vector3 p3, float u)
        {
            const float alpha = 0.5f;
            float t0 = 0f;
            float t1 = t0 + Mathf.Pow(Mathf.Max(0.001f, Vector3.Distance(p0, p1)), alpha);
            float t2 = t1 + Mathf.Pow(Mathf.Max(0.001f, Vector3.Distance(p1, p2)), alpha);
            float t3 = t2 + Mathf.Pow(Mathf.Max(0.001f, Vector3.Distance(p2, p3)), alpha);
            float t = Mathf.Lerp(t1, t2, u);

            Vector3 A1 = (t1 - t) / (t1 - t0) * p0 + (t - t0) / (t1 - t0) * p1;
            Vector3 A2 = (t2 - t) / (t2 - t1) * p1 + (t - t1) / (t2 - t1) * p2;
            Vector3 A3 = (t3 - t) / (t3 - t2) * p2 + (t - t2) / (t3 - t2) * p3;

            Vector3 B1 = (t2 - t) / (t2 - t0) * A1 + (t - t0) / (t2 - t0) * A2;
            Vector3 B2 = (t3 - t) / (t3 - t1) * A2 + (t - t1) / (t3 - t1) * A3;

            return (t2 - t) / (t2 - t1) * B1 + (t - t1) / (t2 - t1) * B2;
        }

#if UNITY_EDITOR
        [MenuItem("Mise Maker/Rebuild Track From JSON")]
        public static void RebuildTrackMenu()
        {
            var builder = UnityEngine.Object.FindFirstObjectByType<TrackSplineBuilder>();
            if (builder == null)
            {
                Debug.LogWarning("[Driftline] No TrackSplineBuilder found in active scene.");
                return;
            }
            builder.RebuildTrack();
            Debug.Log("[Driftline] Rebuilt 3D road deck, guardrails & boost pads from coastal_circuit.track.json");
        }
#endif
    }
}
