using UnityEngine;

namespace Driftline
{
    /// <summary>
    /// Smooth arcade chase camera with drift look-ahead, boost pull-back, and speed-reactive FOV.
    /// </summary>
    public sealed class ChaseCameraFollow : MonoBehaviour
    {
        public Transform target;
        public ArcadeCarController carController;
        public Vector3 localOffset = new Vector3(0f, 4.3f, -10.8f);
        public Vector3 lookAheadOffset = new Vector3(0f, 1.5f, 8.0f);
        public float positionLerp = 9.5f;
        public float rotationLerp = 11f;

        private Camera _cam;
        private float _lateralBias;
        private float _boostPullback;

        private void Awake()
        {
            _cam = GetComponent<Camera>();
            if (carController == null && target != null)
            {
                carController = target.GetComponent<ArcadeCarController>();
            }
        }

        private void LateUpdate()
        {
            if (target == null) return;
            float dt = Mathf.Min(Time.deltaTime, 0.05f);

            float targetLat = carController != null ? carController.SteerInput * (carController.IsDrifting ? 1.8f : 0.7f) : 0f;
            float targetPull = carController != null && carController.IsBoosting ? -1.6f : 0f;
            _lateralBias = Mathf.Lerp(_lateralBias, targetLat, 1f - Mathf.Exp(-5f * dt));
            _boostPullback = Mathf.Lerp(_boostPullback, targetPull, 1f - Mathf.Exp(-6f * dt));

            Vector3 dynamicOffset = localOffset + new Vector3(-_lateralBias * 0.45f, 0f, _boostPullback);
            Vector3 desiredPos = target.TransformPoint(dynamicOffset);
            transform.position = Vector3.Lerp(transform.position, desiredPos, 1f - Mathf.Exp(-positionLerp * dt));

            Vector3 dynamicLook = lookAheadOffset + new Vector3(_lateralBias * 1.4f, 0f, 0f);
            Vector3 lookTarget = target.TransformPoint(dynamicLook);
            Vector3 dir = lookTarget - transform.position;
            if (dir.sqrMagnitude > 0.001f)
            {
                Quaternion desiredRot = Quaternion.LookRotation(dir.normalized, Vector3.up);
                transform.rotation = Quaternion.Slerp(transform.rotation, desiredRot, 1f - Mathf.Exp(-rotationLerp * dt)).normalized;
            }

            if (_cam != null && carController != null && carController.handling != null)
            {
                float baseFov = carController.handling.chaseCameraFov;
                float speedFov = carController.NormalizedSpeed * 5.5f;
                float boostFov = carController.IsBoosting ? carController.handling.boostCameraFovDelta : 0f;
                _cam.fieldOfView = Mathf.Lerp(_cam.fieldOfView, baseFov + speedFov + boostFov, 1f - Mathf.Exp(-6f * dt));
            }
        }
    }
}
