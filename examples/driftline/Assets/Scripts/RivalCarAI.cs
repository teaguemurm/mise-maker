using UnityEngine;

namespace Driftline
{
    /// <summary>
    /// Smooth spline-following rival racer with lane weaving, banking alignment, and gentle rubber-banding.
    /// </summary>
    public sealed class RivalCarAI : MonoBehaviour
    {
        public TrackSplineBuilder trackBuilder;
        public ArcadeCarController playerCar;
        public Transform visualRoot;
        public float cruiseSpeedMs = 34f;
        public float startDistanceOffset = 10f;
        public float preferredLaneOffset = -2.6f;
        public float rideHeight = 0.04f;

        public float TrackDistance { get; private set; }
        public float TrackProgress { get; private set; }
        public float TotalDistanceTraveled { get; private set; }
        public bool RacingEnabled { get; set; } = true;

        private float _weavePhase;
        private float _currentSpeed;

        private void Start()
        {
            if (trackBuilder == null) trackBuilder = FindFirstObjectByType<TrackSplineBuilder>();
            if (playerCar == null) playerCar = FindFirstObjectByType<ArcadeCarController>();
            _weavePhase = preferredLaneOffset * 0.7f;
            ResetToStart();
        }

        public void ResetToStart()
        {
            if (trackBuilder == null || trackBuilder.SampleCount == 0) return;
            TrackDistance = Mathf.Repeat(startDistanceOffset, trackBuilder.TotalLength);
            TotalDistanceTraveled = startDistanceOffset;
            _currentSpeed = 0f;
            ApplySplinePose(0f);
        }

        private void Update()
        {
            if (trackBuilder == null || trackBuilder.SampleCount == 0) return;
            float dt = Mathf.Min(Time.deltaTime, 0.05f);

            float targetSpeed = RacingEnabled ? cruiseSpeedMs : 0f;
            // Gentle arcade rubber-banding so rivals stay competitive without jarring warps
            if (RacingEnabled && playerCar != null)
            {
                float gap = TotalDistanceTraveled - playerCar.TotalDistanceTraveled;
                if (gap > 35f) targetSpeed *= 0.84f;
                else if (gap < -30f) targetSpeed *= 1.16f;
            }

            _currentSpeed = Mathf.MoveTowards(_currentSpeed, targetSpeed, 22f * dt);
            float step = _currentSpeed * dt;
            TrackDistance = Mathf.Repeat(TrackDistance + step, Mathf.Max(1f, trackBuilder.TotalLength));
            TotalDistanceTraveled += step;
            TrackProgress = TrackDistance / Mathf.Max(1f, trackBuilder.TotalLength);

            ApplySplinePose(dt);
        }

        private void ApplySplinePose(float dt)
        {
            var s = trackBuilder.SampleAtDistance(TrackDistance);
            float maxLane = Mathf.Max(1.2f, s.Width * 0.5f - 2.2f);
            float weave = Mathf.Sin(TotalDistanceTraveled * 0.025f + _weavePhase) * 1.1f;
            float lat = Mathf.Clamp(preferredLaneOffset + weave, -maxLane, maxLane);

            Vector3 targetPos = s.Position + s.Right * lat + s.Up * rideHeight;
            Quaternion targetRot = Quaternion.LookRotation(s.Forward, s.Up);

            if (dt <= 0f)
            {
                transform.SetPositionAndRotation(targetPos, targetRot);
            }
            else
            {
                transform.position = Vector3.Lerp(transform.position, targetPos, 1f - Mathf.Exp(-16f * dt));
                transform.rotation = Quaternion.Slerp(transform.rotation, targetRot, 1f - Mathf.Exp(-12f * dt)).normalized;
            }

            if (visualRoot != null)
            {
                float lean = Mathf.Clamp(s.BankingDeg * 0.25f, -5f, 5f);
                visualRoot.localRotation = Quaternion.Euler(0f, 0f, lean);
            }
        }
    }
}
