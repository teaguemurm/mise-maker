using System.IO;
using UnityEngine;

namespace Driftline
{
    /// <summary>
    /// Arcade circuit drift controller driven by VehicleHandlingConfig (ScriptableObject)
    /// with live fallback to Assets/StreamingAssets/Tuning/VehicleHandlingConfig.json.
    /// </summary>
    [RequireComponent(typeof(Rigidbody))]
    public sealed class ArcadeCarController : MonoBehaviour
    {
        public VehicleHandlingConfig handling;
        public Camera chaseCamera;

        private Rigidbody _rb;
        private float _boostTimer;
        private float _currentSpeedMs;

        private void Awake()
        {
            _rb = GetComponent<Rigidbody>();
            _rb.interpolation = RigidbodyInterpolation.Interpolate;
            LoadFallbackTuningIfMissing();
        }

        private void LoadFallbackTuningIfMissing()
        {
            if (handling != null) return;
            handling = ScriptableObject.CreateInstance<VehicleHandlingConfig>();
            string path = Path.Combine(Application.streamingAssetsPath, "Tuning/VehicleHandlingConfig.json");
            if (File.Exists(path))
            {
                JsonUtility.FromJsonOverwrite(File.ReadAllText(path), handling);
            }
        }

        private void Update()
        {
            if (_boostTimer > 0f) _boostTimer = Mathf.Max(0f, _boostTimer - Time.deltaTime);

            if (Input.GetKeyDown(KeyCode.Space) && _boostTimer <= 0f && handling != null)
            {
                _boostTimer = handling.boostDurationSeconds;
            }

            if (chaseCamera != null && handling != null)
            {
                float targetFov = handling.chaseCameraFov + (_boostTimer > 0f ? handling.boostCameraFovDelta : 0f);
                chaseCamera.fieldOfView = Mathf.Lerp(chaseCamera.fieldOfView, targetFov, Time.deltaTime * 6f);
            }
        }

        private void FixedUpdate()
        {
            if (handling == null) return;

            float throttle = Input.GetAxis("Vertical");
            float steer = Input.GetAxis("Horizontal");
            bool drifting = Input.GetKey(KeyCode.LeftShift) || Input.GetKey(KeyCode.RightShift);

            float maxSpeedMs = (handling.topSpeedKmh / 3.6f) * (_boostTimer > 0f ? handling.boostMultiplier : 1f);
            float accel = throttle >= 0f ? handling.acceleration : handling.brakeForce;
            _currentSpeedMs = Mathf.MoveTowards(_currentSpeedMs, throttle * maxSpeedMs, accel * Time.fixedDeltaTime);

            float turnRate = steer * handling.steerResponsiveness * (drifting ? 1.45f : 1.0f) * 28f * Time.fixedDeltaTime;
            if (Mathf.Abs(_currentSpeedMs) > 0.5f)
            {
                transform.Rotate(0f, turnRate * Mathf.Sign(_currentSpeedMs), 0f);
            }

            Vector3 forwardVel = transform.forward * _currentSpeedMs;
            Vector3 lateralVel = Vector3.Project(_rb.linearVelocity, transform.right);
            float grip = drifting ? handling.driftGrip : 0.92f;
            Vector3 nextVel = forwardVel + lateralVel * (1f - grip);
            nextVel.y = _rb.linearVelocity.y - handling.downforce * 0.05f * Time.fixedDeltaTime;
            _rb.linearVelocity = nextVel;
        }

        public void TriggerBoostPad()
        {
            if (handling != null)
            {
                _boostTimer = handling.boostDurationSeconds;
            }
        }
    }
}
