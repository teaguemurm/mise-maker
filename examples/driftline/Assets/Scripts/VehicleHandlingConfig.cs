using UnityEngine;

namespace Driftline
{
    [CreateAssetMenu(fileName = "VehicleHandlingConfig", menuName = "Driftline/Vehicle Handling Config")]
    public sealed class VehicleHandlingConfig : ScriptableObject
    {
        [Header("Identity")]
        public string vehicleName = "Apex GT";
        public string liveryAccentHex = "#e63946";

        [Header("Speed & Acceleration")]
        [Range(80f, 260f)] public float topSpeedKmh = 185f;
        [Range(8f, 45f)] public float acceleration = 26f;
        [Range(10f, 60f)] public float brakeForce = 34f;
        [Range(1.5f, 8f)] public float steerResponsiveness = 4.25f;

        [Header("Drift & Boost")]
        [Range(0.15f, 0.95f)] public float driftGrip = 0.45f;
        [Range(1.1f, 1.8f)] public float boostMultiplier = 1.35f;
        [Range(0.5f, 4.0f)] public float boostDurationSeconds = 1.8f;
        public float downforce = 12.0f;

        [Header("Chase Camera & Audio")]
        [Range(45f, 85f)] public float chaseCameraFov = 62f;
        public float boostCameraFovDelta = 10f;
        public string engineLoopAudio = "Audio/engine_loop.ogg";
        public string boostSfxAudio = "Audio/boost_whoosh.ogg";
    }
}
