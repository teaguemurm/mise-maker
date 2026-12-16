using UnityEngine;

namespace Driftline
{
    /// <summary>
    /// Simple racing-line AI that follows the loaded TrackSplineBuilder centerline.
    /// </summary>
    public sealed class RivalCarAI : MonoBehaviour
    {
        public TrackSplineBuilder trackBuilder;
        public float cruiseSpeedMs = 34f;
        public float turnLerp = 5.5f;

        private int _targetIndex;

        private void Update()
        {
            if (trackBuilder == null || trackBuilder.CenterlinePoints.Count < 2) return;

            var pts = trackBuilder.CenterlinePoints;
            Vector3 target = pts[_targetIndex % pts.Count];
            Vector3 toTarget = target - transform.position;
            toTarget.y = 0f;

            if (toTarget.magnitude < 5.0f)
            {
                _targetIndex = (_targetIndex + 1) % pts.Count;
                return;
            }

            if (toTarget.sqrMagnitude > 0.0001f)
            {
                Quaternion look = Quaternion.LookRotation(toTarget.normalized, Vector3.up);
                transform.rotation = Quaternion.Slerp(transform.rotation, look, Time.deltaTime * turnLerp).normalized;
            }
            transform.position += transform.forward * (cruiseSpeedMs * Time.deltaTime);
        }
    }
}
