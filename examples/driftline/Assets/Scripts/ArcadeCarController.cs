using System;
using System.IO;
using UnityEngine;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace Driftline
{
    /// <summary>
    /// Smooth arcade circuit drift controller driven by VehicleHandlingConfig (ScriptableObject)
    /// with live fallback to Assets/StreamingAssets/Tuning/VehicleHandlingConfig.json.
    /// Uses spline-grounded surface alignment (zero triangle-seam bounce or flipping),
    /// soft guardrail containment, Drift Mini-Turbo charging, dual tire/boost trails, and Kenney SFX.
    /// </summary>
    public sealed class ArcadeCarController : MonoBehaviour
    {
        [Header("References")]
        public VehicleHandlingConfig handling;
        public TrackSplineBuilder trackBuilder;
        public Transform visualRoot;
        public Camera chaseCamera;

        [Header("Audio (CC0 Kenney)")]
        public AudioClip engineClip;
        public AudioClip driftClip;
        public AudioClip boostClip;

        [Header("VFX Trails")]
        public TrailRenderer leftSkidTrail;
        public TrailRenderer rightSkidTrail;
        public TrailRenderer leftBoostTrail;
        public TrailRenderer rightBoostTrail;

        [Header("Tuning Overrides")]
        public float rideHeight = 0.04f;
        public float boostCooldownSeconds = 3.5f;

        // Public telemetry for DriftlineHUD & RaceManager
        public float SpeedKmh => Mathf.Abs(_speedMs) * 3.6f;
        public float NormalizedSpeed => handling != null && handling.topSpeedKmh > 1f
            ? Mathf.Clamp01(SpeedKmh / (handling.topSpeedKmh * handling.boostMultiplier))
            : 0f;
        public bool IsDrifting => _isDrifting;
        public bool IsBoosting => _boostTimer > 0f;
        public float BoostNormalized => _boostTimer > 0f && handling != null
            ? Mathf.Clamp01(_boostTimer / Mathf.Max(0.1f, handling.boostDurationSeconds))
            : Mathf.Clamp01(1f - (_boostCooldownTimer / Mathf.Max(0.1f, boostCooldownSeconds)));
        public float BoostReadyNormalized => Mathf.Clamp01(1f - (_boostCooldownTimer / Mathf.Max(0.1f, boostCooldownSeconds)));
        public float DriftChargeNormalized => _driftCharge;
        public float SteerInput => _smoothedSteer;
        public float TrackDistance { get; private set; }
        public float TrackProgress { get; private set; }
        public float TotalDistanceTraveled { get; private set; }
        public bool InputEnabled { get; set; } = true;

        public event Action<string> OnBannerEvent;

        private float _speedMs;
        private float _boostTimer;
        private float _boostCooldownTimer;
        private float _boostPadLockout;
        private float _driftCharge;
        private float _driftSlipAngle;
        private float _driftLockDir;
        private float _bodyRoll;
        private float _bodyPitch;
        private float _smoothedSteer;
        private bool _isDrifting;
        private int _trackHint = -1;
        private float _prevTrackDist;
        private Vector3 _headingDir = Vector3.left;
        private Vector3 _surfaceUp = Vector3.up;
        private Vector3 _spawnPos;
        private Vector3 _spawnForward;

        private AudioSource _engineSrc;
        private AudioSource _driftSrc;
        private AudioSource _sfxSrc;

        private void Awake()
        {
            if (trackBuilder == null) trackBuilder = FindFirstObjectByType<TrackSplineBuilder>();
            if (chaseCamera == null) chaseCamera = Camera.main;
            LoadFallbackTuningIfMissing();

            var rb = GetComponent<Rigidbody>();
            if (rb != null)
            {
                rb.isKinematic = true;
                rb.useGravity = false;
            }

            SetupAudioSources();
        }

        private void Start()
        {
            SnapToStartGrid();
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

        private void SetupAudioSources()
        {
            if (engineClip != null)
            {
                _engineSrc = gameObject.AddComponent<AudioSource>();
                _engineSrc.clip = engineClip;
                _engineSrc.loop = true;
                _engineSrc.volume = 0.24f;
                _engineSrc.pitch = 0.8f;
                _engineSrc.playOnAwake = false;
                _engineSrc.Play();
            }
            if (driftClip != null)
            {
                _driftSrc = gameObject.AddComponent<AudioSource>();
                _driftSrc.clip = driftClip;
                _driftSrc.loop = true;
                _driftSrc.volume = 0f;
                _driftSrc.pitch = 1.05f;
                _driftSrc.playOnAwake = false;
                _driftSrc.Play();
            }
            _sfxSrc = gameObject.AddComponent<AudioSource>();
            _sfxSrc.playOnAwake = false;
            _sfxSrc.volume = 0.55f;
        }

        public void SnapToStartGrid()
        {
            if (trackBuilder != null && trackBuilder.SampleCount > 0)
            {
                float startDist = Mathf.Max(0f, trackBuilder.TotalLength - 4.5f);
                var s = trackBuilder.SampleAtDistance(startDist);
                _spawnPos = s.Position + s.Up * rideHeight;
                _spawnForward = s.Forward;
                _headingDir = s.Forward;
                _surfaceUp = s.Up;
                transform.position = _spawnPos;
                transform.rotation = Quaternion.LookRotation(_headingDir, _surfaceUp);
                var proj = trackBuilder.ProjectPointToTrack(transform.position);
                _trackHint = proj.SampleIndex;
                TrackDistance = proj.DistanceAlongTrack;
                TrackProgress = proj.NormalizedProgress;
                _prevTrackDist = TrackDistance;
            }
            else
            {
                _spawnPos = transform.position;
                _spawnForward = transform.forward;
                _headingDir = transform.forward;
            }
            _speedMs = 0f;
            _boostTimer = 0f;
            _boostCooldownTimer = 0f;
            _driftCharge = 0f;
            _driftSlipAngle = 0f;
            _driftLockDir = 0f;
            TotalDistanceTraveled = 0f;
            ClearTrails();
        }

        public void ResetToStart()
        {
            SnapToStartGrid();
            OnBannerEvent?.Invoke("RESET TO START");
        }

        private void ClearTrails()
        {
            if (leftSkidTrail != null) leftSkidTrail.Clear();
            if (rightSkidTrail != null) rightSkidTrail.Clear();
            if (leftBoostTrail != null) leftBoostTrail.Clear();
            if (rightBoostTrail != null) rightBoostTrail.Clear();
        }

        private void ReadInputs(out float throttle, out float steer, out bool driftHeld, out bool boostPressed, out bool resetPressed)
        {
            throttle = 0f;
            steer = 0f;
            driftHeld = false;
            boostPressed = false;
            resetPressed = false;

            if (!InputEnabled) return;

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
            throttle = Input.GetAxisRaw("Vertical");
            steer = Input.GetAxisRaw("Horizontal");
            driftHeld = Input.GetKey(KeyCode.LeftShift) || Input.GetKey(KeyCode.RightShift);
            boostPressed = Input.GetKeyDown(KeyCode.Space);
            resetPressed = Input.GetKeyDown(KeyCode.R);
#endif
        }

        private void Update()
        {
            if (handling == null) return;
            float dt = Mathf.Min(Time.deltaTime, 0.05f);

            if (_boostTimer > 0f) _boostTimer = Mathf.Max(0f, _boostTimer - dt);
            if (_boostCooldownTimer > 0f) _boostCooldownTimer = Mathf.Max(0f, _boostCooldownTimer - dt);
            if (_boostPadLockout > 0f) _boostPadLockout = Mathf.Max(0f, _boostPadLockout - dt);

            ReadInputs(out float throttle, out float steer, out bool driftHeld, out bool boostPressed, out bool resetPressed);
            if (resetPressed)
            {
                ResetToStart();
                return;
            }

            if (boostPressed && _boostTimer <= 0f && _boostCooldownTimer <= 0f)
            {
                ActivateBoost(handling.boostDurationSeconds, "NITRO BOOST!");
                _boostCooldownTimer = boostCooldownSeconds;
            }

            _smoothedSteer = Mathf.Lerp(_smoothedSteer, steer, 1f - Mathf.Exp(-14f * dt));

            // Drift state & Drift Mini-Turbo charge
            bool canDrift = driftHeld && _speedMs > 12f && (Mathf.Abs(steer) > 0.1f || Mathf.Abs(_driftLockDir) > 0.1f);
            if (canDrift)
            {
                if (!_isDrifting)
                {
                    _driftLockDir = Mathf.Abs(steer) > 0.1f ? Mathf.Sign(steer) : 0f;
                }
                else if (Mathf.Abs(_driftLockDir) < 0.1f && Mathf.Abs(steer) > 0.1f)
                {
                    _driftLockDir = Mathf.Sign(steer);
                }
                _isDrifting = true;
                _driftCharge = Mathf.Clamp01(_driftCharge + dt * 0.82f);
            }
            else
            {
                if (_isDrifting && _driftCharge >= 0.45f)
                {
                    float bonusDur = Mathf.Lerp(0.75f, handling.boostDurationSeconds * 0.85f, _driftCharge);
                    ActivateBoost(bonusDur, "DRIFT TURBO!");
                }
                _isDrifting = false;
                _driftLockDir = 0f;
                _driftCharge = Mathf.MoveTowards(_driftCharge, 0f, dt * 3.5f);
            }

            // Longitudinal acceleration / braking / coasting
            float baseMaxMs = handling.topSpeedKmh / 3.6f;
            float maxMs = baseMaxMs * (_boostTimer > 0f ? handling.boostMultiplier : 1f);
            float reverseMaxMs = baseMaxMs * 0.35f;

            float accelRate;
            float targetSpeed;
            if (throttle > 0.05f)
            {
                targetSpeed = throttle * maxMs;
                accelRate = _boostTimer > 0f ? handling.acceleration * 1.65f : handling.acceleration;
                if (_isDrifting) accelRate *= 0.85f;
            }
            else if (throttle < -0.05f)
            {
                targetSpeed = throttle * reverseMaxMs;
                accelRate = _speedMs > 0.5f ? handling.brakeForce : handling.acceleration * 0.65f;
            }
            else
            {
                targetSpeed = 0f;
                accelRate = handling.brakeForce * 0.32f;
            }

            float prevSpeed = _speedMs;
            _speedMs = Mathf.MoveTowards(_speedMs, targetSpeed, accelRate * dt);
            if (_boostTimer > 0f && _speedMs < baseMaxMs * 1.05f)
            {
                _speedMs = Mathf.MoveTowards(_speedMs, maxMs, handling.acceleration * 1.8f * dt);
            }

            // Steering angular velocity (extra grip-controlled bite while drifting!)
            float speedFactor = Mathf.Clamp01(Mathf.Abs(_speedMs) / 10f);
            float dirSign = _speedMs >= -0.1f ? 1f : -1f;
            float driftSteerBoost = _isDrifting ? Mathf.Lerp(1.55f, 1.2f, handling.driftGrip) : 1.0f;
            float effectiveSteer = _isDrifting
                ? Mathf.Clamp(_smoothedSteer * 0.75f + _driftLockDir * 0.45f, -1.2f, 1.2f)
                : _smoothedSteer;
            float yawDeltaDeg = effectiveSteer * handling.steerResponsiveness * driftSteerBoost * 24f * speedFactor * dirSign * dt;

            _headingDir = Quaternion.AngleAxis(yawDeltaDeg, _surfaceUp) * _headingDir;
            _headingDir = Vector3.ProjectOnPlane(_headingDir, _surfaceUp).normalized;
            if (_headingDir.sqrMagnitude < 0.001f) _headingDir = transform.forward;

            // Integrate world position smoothly along heading
            Vector3 nextPos = transform.position + _headingDir * (_speedMs * dt);

            // Project cleanly onto TrackSplineBuilder for smooth height, banking & guardrail containment
            if (trackBuilder != null && trackBuilder.SampleCount > 0)
            {
                var proj = trackBuilder.ProjectPointToTrack(nextPos, _trackHint);
                _trackHint = proj.SampleIndex;

                // Soft guardrail containment: remove ONLY excess lateral penetration so the car glides along rails
                float maxLateral = Mathf.Max(2.5f, proj.HalfWidth - 1.15f);
                if (Mathf.Abs(proj.LateralOffset) > maxLateral)
                {
                    float sideSign = Mathf.Sign(proj.LateralOffset);
                    float excess = Mathf.Abs(proj.LateralOffset) - maxLateral;
                    nextPos = proj.RoadPoint - proj.Right * (sideSign * excess);

                    // Gently deflect heading parallel to the rail only when angled outward into it
                    Vector3 outwardNormal = proj.Right * sideSign;
                    float intoWall = Vector3.Dot(_headingDir, outwardNormal);
                    if (intoWall > 0f)
                    {
                        Vector3 slideDir = _headingDir - outwardNormal * intoWall;
                        if (slideDir.sqrMagnitude > 0.001f)
                        {
                            _headingDir = Vector3.Slerp(_headingDir, slideDir.normalized, 1f - Mathf.Exp(-14f * dt)).normalized;
                        }
                        _speedMs *= (1f - Mathf.Clamp01(intoWall) * 0.45f * dt);
                    }
                }
                else
                {
                    nextPos = proj.RoadPoint;
                }

                _surfaceUp = Vector3.Slerp(_surfaceUp, proj.Up, 1f - Mathf.Exp(-12f * dt)).normalized;
                _headingDir = Vector3.ProjectOnPlane(_headingDir, _surfaceUp).normalized;

                transform.position = nextPos + _surfaceUp * rideHeight;
                Quaternion targetRot = Quaternion.LookRotation(_headingDir, _surfaceUp);
                transform.rotation = Quaternion.Slerp(transform.rotation, targetRot, 1f - Mathf.Exp(-18f * dt)).normalized;

                // Accumulate forward progress & check spline-anchored boost pads
                float len = Mathf.Max(1f, trackBuilder.TotalLength);
                float deltaDist = proj.DistanceAlongTrack - _prevTrackDist;
                if (deltaDist < -len * 0.5f) deltaDist += len;
                else if (deltaDist > len * 0.5f) deltaDist -= len;
                TotalDistanceTraveled += deltaDist;
                _prevTrackDist = proj.DistanceAlongTrack;
                TrackDistance = proj.DistanceAlongTrack;
                TrackProgress = proj.NormalizedProgress;

                if (_boostPadLockout <= 0f && trackBuilder.IsOnBoostZone(proj.DistanceAlongTrack, proj.LateralOffset))
                {
                    TriggerBoostPad();
                }
            }
            else
            {
                transform.position = nextPos;
                transform.rotation = Quaternion.LookRotation(_headingDir, Vector3.up);
            }

            // Visual chassis animation: drift slip yaw + corner roll + accel/brake pitch
            float targetSlip = _isDrifting ? (_driftLockDir * 19f + _smoothedSteer * 6f) : (_smoothedSteer * 3.5f * speedFactor);
            float targetRoll = -_smoothedSteer * (_isDrifting ? 6.5f : 3.5f) * speedFactor;
            float accelVisual = (_speedMs - prevSpeed) / Mathf.Max(0.001f, dt);
            float targetPitch = Mathf.Clamp(-accelVisual * 0.14f, -4.5f, 4.5f);

            _driftSlipAngle = Mathf.Lerp(_driftSlipAngle, targetSlip, 1f - Mathf.Exp(-10f * dt));
            _bodyRoll = Mathf.Lerp(_bodyRoll, targetRoll, 1f - Mathf.Exp(-10f * dt));
            _bodyPitch = Mathf.Lerp(_bodyPitch, targetPitch, 1f - Mathf.Exp(-8f * dt));

            if (visualRoot != null)
            {
                visualRoot.localRotation = Quaternion.Euler(_bodyPitch, _driftSlipAngle, _bodyRoll);
            }

            UpdateVfxAndAudio(dt);
        }

        private void UpdateVfxAndAudio(float dt)
        {
            bool emitSkids = _isDrifting && _speedMs > 12f;
            if (leftSkidTrail != null) leftSkidTrail.emitting = emitSkids;
            if (rightSkidTrail != null) rightSkidTrail.emitting = emitSkids;

            bool emitBoost = _boostTimer > 0f;
            if (leftBoostTrail != null) leftBoostTrail.emitting = emitBoost;
            if (rightBoostTrail != null) rightBoostTrail.emitting = emitBoost;

            if (_engineSrc != null)
            {
                float targetPitch = Mathf.Lerp(0.76f, 1.62f, NormalizedSpeed) + (emitBoost ? 0.22f : 0f);
                _engineSrc.pitch = Mathf.Lerp(_engineSrc.pitch, targetPitch, 1f - Mathf.Exp(-8f * dt));
                _engineSrc.volume = Mathf.Lerp(0.16f, 0.34f, NormalizedSpeed);
            }
            if (_driftSrc != null)
            {
                float targetDriftVol = emitSkids ? 0.38f : 0f;
                _driftSrc.volume = Mathf.Lerp(_driftSrc.volume, targetDriftVol, 1f - Mathf.Exp(-12f * dt));
                _driftSrc.pitch = 0.96f + _driftCharge * 0.25f;
            }
        }

        public void TriggerBoostPad()
        {
            if (handling == null || _boostPadLockout > 0f) return;
            _boostPadLockout = 1.2f;
            ActivateBoost(handling.boostDurationSeconds, "BOOST PAD!");
        }

        private void ActivateBoost(float duration, string label)
        {
            _boostTimer = Mathf.Max(_boostTimer, duration);
            if (_sfxSrc != null && boostClip != null)
            {
                _sfxSrc.PlayOneShot(boostClip, 0.72f);
            }
            OnBannerEvent?.Invoke(label);
        }
    }
}
