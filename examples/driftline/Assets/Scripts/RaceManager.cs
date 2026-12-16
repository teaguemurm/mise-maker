using System;
using UnityEngine;
#if ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace Driftline
{
    /// <summary>
    /// Coordinates the 3-lap coastal circuit race loop: countdown launch, checkpoint-gated lap counting,
    /// live race position (1st/2nd/3rd), lap/best timers, and lap chime audio.
    /// </summary>
    public sealed class RaceManager : MonoBehaviour
    {
        public ArcadeCarController playerCar;
        public RivalCarAI[] rivals;
        public TrackSplineBuilder trackBuilder;
        public AudioClip lapChimeClip;

        public int CurrentLap { get; private set; } = 1;
        public int TotalLaps { get; private set; } = 3;
        public int RacePosition { get; private set; } = 1;
        public int TotalRacers => 1 + (rivals != null ? rivals.Length : 0);
        public float CurrentLapTime { get; private set; }
        public float BestLapTime { get; private set; } = -1f;
        public bool RaceFinished { get; private set; }
        public bool CountdownActive => _countdownTimer > 0f;

        public event Action<string> OnRaceBanner;

        private float _countdownTimer = 1.6f;
        private int _lastCountdownInt = 4;
        private bool _passedHalfway;
        private float _prevProgress;
        private AudioSource _audio;

        private void Awake()
        {
            if (playerCar == null) playerCar = FindFirstObjectByType<ArcadeCarController>();
            if (trackBuilder == null) trackBuilder = FindFirstObjectByType<TrackSplineBuilder>();
            if (rivals == null || rivals.Length == 0) rivals = FindObjectsByType<RivalCarAI>(FindObjectsSortMode.None);

            _audio = gameObject.AddComponent<AudioSource>();
            _audio.playOnAwake = false;
            _audio.volume = 0.65f;
        }

        private void Start()
        {
            if (trackBuilder != null && trackBuilder.LoadedTrack != null && trackBuilder.LoadedTrack.laps > 0)
            {
                TotalLaps = trackBuilder.LoadedTrack.laps;
            }
            StartNewRace();
        }

        public void StartNewRace()
        {
            CurrentLap = 1;
            CurrentLapTime = 0f;
            RaceFinished = false;
            _passedHalfway = false;
            _countdownTimer = 1.5f;
            _lastCountdownInt = 4;

            if (playerCar != null)
            {
                playerCar.SnapToStartGrid();
                playerCar.InputEnabled = false;
                _prevProgress = playerCar.TrackProgress;
            }
            if (rivals != null)
            {
                foreach (var r in rivals)
                {
                    if (r == null) continue;
                    r.ResetToStart();
                    r.RacingEnabled = false;
                }
            }
            UpdatePosition();
        }

        private void Update()
        {
            float dt = Mathf.Min(Time.deltaTime, 0.05f);

            if (RaceFinished)
            {
                bool restartPressed = false;
#if ENABLE_INPUT_SYSTEM
                var kb = Keyboard.current;
                if (kb != null && (kb.enterKey.wasPressedThisFrame || kb.rKey.wasPressedThisFrame)) restartPressed = true;
#endif
#if ENABLE_LEGACY_INPUT_MANAGER
                if (Input.GetKeyDown(KeyCode.Return) || Input.GetKeyDown(KeyCode.R)) restartPressed = true;
#endif
                if (restartPressed) StartNewRace();
                return;
            }

            if (_countdownTimer > 0f)
            {
                _countdownTimer -= dt;
                int step = Mathf.CeilToInt(_countdownTimer * 2f); // snappy 0.5s ticks: 3, 2, 1
                if (step != _lastCountdownInt && step >= 1 && step <= 3)
                {
                    _lastCountdownInt = step;
                    OnRaceBanner?.Invoke(step.ToString());
                }
                if (_countdownTimer <= 0f)
                {
                    if (playerCar != null) playerCar.InputEnabled = true;
                    if (rivals != null)
                    {
                        foreach (var r in rivals)
                        {
                            if (r != null) r.RacingEnabled = true;
                        }
                    }
                    PlayChime(1.25f);
                    OnRaceBanner?.Invoke("GO!");
                }
                return;
            }

            CurrentLapTime += dt;
            UpdatePosition();

            if (playerCar == null) return;
            float prog = playerCar.TrackProgress;
            if (prog > 0.38f && prog < 0.72f)
            {
                _passedHalfway = true;
            }

            // Detect clean forward crossing of start/finish line (progress wraps 0.85+ -> < 0.20)
            if (_passedHalfway && _prevProgress > 0.75f && prog < 0.25f)
            {
                _passedHalfway = false;
                bool isBest = BestLapTime < 0f || CurrentLapTime < BestLapTime;
                if (isBest) BestLapTime = CurrentLapTime;

                if (CurrentLap >= TotalLaps)
                {
                    RaceFinished = true;
                    PlayChime(1.35f);
                    OnRaceBanner?.Invoke($"FINISH · {FormatOrdinal(RacePosition)} PLACE!  (ENTER TO RESTART)");
                }
                else
                {
                    CurrentLap++;
                    CurrentLapTime = 0f;
                    PlayChime(CurrentLap == TotalLaps ? 1.18f : 1.0f);
                    string lapMsg = CurrentLap == TotalLaps
                        ? (isBest ? "FINAL LAP! · BEST LAP" : "FINAL LAP!")
                        : (isBest ? $"LAP {CurrentLap} / {TotalLaps} · BEST LAP!" : $"LAP {CurrentLap} / {TotalLaps}");
                    OnRaceBanner?.Invoke(lapMsg);
                }
            }
            _prevProgress = prog;
        }

        private void UpdatePosition()
        {
            if (playerCar == null) return;
            int pos = 1;
            float playerScore = playerCar.TotalDistanceTraveled;
            if (rivals != null)
            {
                foreach (var r in rivals)
                {
                    if (r != null && r.TotalDistanceTraveled > playerScore) pos++;
                }
            }
            RacePosition = pos;
        }

        private void PlayChime(float pitch)
        {
            if (_audio == null || lapChimeClip == null) return;
            _audio.pitch = pitch;
            _audio.PlayOneShot(lapChimeClip, 0.75f);
        }

        public static string FormatOrdinal(int place)
        {
            return place switch
            {
                1 => "1ST",
                2 => "2ND",
                3 => "3RD",
                _ => $"{place}TH",
            };
        }

        public static string FormatTime(float seconds)
        {
            if (seconds < 0f) return "--:--.--";
            int mins = Mathf.FloorToInt(seconds / 60f);
            float rem = seconds - mins * 60f;
            return $"{mins:00}:{rem:00.00}";
        }
    }
}
