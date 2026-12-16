using System.IO;
using UnityEngine;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace Driftline
{
    /// <summary>
    /// Arcade circuit drift controller driven by VehicleHandlingConfig (ScriptableObject)
    /// with live fallback to Assets/StreamingAssets/Tuning/VehicleHandlingConfig.json.
    /// Supports both Legacy Input Manager and Unity Input System.
    /// </summary>
    [RequireComponent(typeof(Rigidbody))]
    public sealed class ArcadeCarController : MonoBehaviour
    {
        public VehicleHandlingConfig handling;
        public Camera chaseCamera;

        private Rigidbody _rb;
        private float _boostTimer;
        private float _currentSpeedMs;
        private bool _drifting;
        private Vector3 _spawnPos;
        private Quaternion _spawnRot;

        private void Awake()
        {
            _rb = GetComponent<Rigidbody>();
            _rb.interpolation = RigidbodyInterpolation.Interpolate;
            _rb.constraints = RigidbodyConstraints.FreezeRotationX | RigidbodyConstraints.FreezeRotationZ;
            _spawnPos = transform.position;
            _spawnRot = transform.rotation;
            if (chaseCamera == null) chaseCamera = Camera.main;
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

        private static bool GetKey(KeyCode legacyKey, bool inputSystemCheck)
        {
            if (inputSystemCheck) return true;
#if ENABLE_LEGACY_INPUT_MANAGER
            return Input.GetKey(legacyKey);
#else
            return false;
#endif
        }

        private static bool GetKeyDown(KeyCode legacyKey, bool inputSystemCheck)
        {
            if (inputSystemCheck) return true;
#if ENABLE_LEGACY_INPUT_MANAGER
            return Input.GetKeyDown(legacyKey);
#else
            return false;
#endif
        }

        private void ReadInputs(out float throttle, out float steer, out bool driftHeld, out bool boostPressed, out bool resetPressed)
        {
            throttle = 0f;
            steer = 0f;
            driftHeld = false;
            boostPressed = false;
            resetPressed = false;

#if ENABLE_INPUT_SYSTEM
            var kb = Keyboard.current;
            if (kb != null)
            {
                if (kb.wKey.isPressed || kb.upArrowKey.isPressed) throttle += 1f;
                if (kb.sKey.isPressed || kb.downArrowKey.isPressed) throttle -= 1f;
                if (kb.dKey.isPressed || kb.rightArrowKey.isPressed) steer += 1f;
                if (kb.aKey.isPressed || kb.leftArrowKey.isPressed) steer -= 1f;
                driftHeld = kb.leftShiftKey.isPressed || kb.rightShiftKey.isPressed;
                boostPressed = kb.spaceKey.wasPressedThisFrame;
                resetPressed = kb.rKey.wasPressedThisFrame;
                return;
            }
#endif
#if ENABLE_LEGACY_INPUT_MANAGER
            throttle = Input.GetAxis("Vertical");
            steer = Input.GetAxis("Horizontal");
            driftHeld = Input.GetKey(KeyCode.LeftShift) || Input.GetKey(KeyCode.RightShift);
            boostPressed = Input.GetKeyDown(KeyCode.Space);
            resetPressed = Input.GetKeyDown(KeyCode.R);
#endif
        }

        private void Update()
        {
            if (_boostTimer > 0f) _boostTimer = Mathf.Max(0f, _boostTimer - Time.deltaTime);

            ReadInputs(out _, out _, out _, out bool boostPressed, out bool resetPressed);
            if (boostPressed && _boostTimer <= 0f && handling != null)
            {
                _boostTimer = handling.boostDurationSeconds;
            }
            if (resetPressed)
            {
                ResetToStart();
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

            ReadInputs(out float throttle, out float steer, out bool drifting, out _, out _);
            _drifting = drifting;

            float maxSpeedMs = (handling.topSpeedKmh / 3.6f) * (_boostTimer > 0f ? handling.boostMultiplier : 1f);
            float accel = throttle >= 0f ? handling.acceleration : handling.brakeForce;
            float targetSpeed = throttle * maxSpeedMs;
            if (Mathf.Abs(throttle) < 0.05f) accel = handling.brakeForce * 0.45f;
            _currentSpeedMs = Mathf.MoveTowards(_currentSpeedMs, targetSpeed, accel * Time.fixedDeltaTime);

            float turnRate = steer * handling.steerResponsiveness * (drifting ? 1.45f : 1.0f) * 28f * Time.fixedDeltaTime;
            if (Mathf.Abs(_currentSpeedMs) > 0.5f)
            {
                Quaternion delta = Quaternion.Euler(0f, turnRate * Mathf.Sign(_currentSpeedMs), 0f);
                _rb.MoveRotation((_rb.rotation * delta).normalized);
            }

            Vector3 forwardVel = transform.forward * _currentSpeedMs;
            Vector3 lateralVel = Vector3.Project(_rb.linearVelocity, transform.right);
            float grip = drifting ? handling.driftGrip : 0.92f;
            Vector3 nextVel = forwardVel + lateralVel * (1f - grip);
            nextVel.y = _rb.linearVelocity.y - handling.downforce * 0.05f * Time.fixedDeltaTime;
            _rb.linearVelocity = nextVel;

            // Respawn automatically if car falls off the cliff into the ocean
            if (transform.position.y < -8f)
            {
                ResetToStart();
            }
        }

        public void ResetToStart()
        {
            _currentSpeedMs = 0f;
            _boostTimer = 0f;
            _rb.linearVelocity = Vector3.zero;
            _rb.angularVelocity = Vector3.zero;
            transform.SetPositionAndRotation(_spawnPos + Vector3.up * 0.5f, _spawnRot);
        }

        public void TriggerBoostPad()
        {
            if (handling != null)
            {
                _boostTimer = handling.boostDurationSeconds;
            }
        }

        private void OnGUI()
        {
            float kmh = Mathf.Abs(_currentSpeedMs) * 3.6f;
            string vehicleLabel = handling != null ? handling.vehicleName : "Apex GT";
            GUI.Box(new Rect(14, 14, 240, 84), "");
            GUI.Label(new Rect(24, 20, 220, 22), $"<b>DRIFTLINE</b> · {vehicleLabel}");
            GUI.Label(new Rect(24, 42, 220, 22), $"Speed: <b>{kmh:F0} km/h</b>" + (_boostTimer > 0f ? "  [BOOST]" : _drifting ? "  [DRIFT]" : ""));
            GUI.Label(new Rect(24, 66, 220, 22), "WASD/Arrows Drive · Shift Drift · Space Boost · R Reset");
        }
    }
}
