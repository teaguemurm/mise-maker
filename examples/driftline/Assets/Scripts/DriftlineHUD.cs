using UnityEngine;
using UnityEngine.UI;

namespace Driftline
{
    /// <summary>
    /// Crisp Unity uGUI Canvas arcade HUD powered by 9-sliced CC0 Kenney UI Pack sprites
    /// and Kenney Future typography (zero OnGUI debug boxes).
    /// </summary>
    public sealed class DriftlineHUD : MonoBehaviour
    {
        [Header("Gameplay References")]
        public ArcadeCarController playerCar;
        public RaceManager raceManager;

        [Header("Kenney UI Pack Sprites & Fonts")]
        public Sprite panelDarkSprite;
        public Sprite panelInsetSprite;
        public Sprite badgeGoldSprite;
        public Sprite badgeEmeraldSprite;
        public Sprite badgeRedSprite;
        public Sprite barBgSprite;
        public Sprite barFillGoldSprite;
        public Sprite barFillEmeraldSprite;
        public Sprite keycapSprite;
        public Sprite chevronSprite;
        public Font titleFont;
        public Font bodyFont;

        private Text _posText;
        private Text _posSubText;
        private Image _posBadgeImg;
        private Text _lapText;
        private Text _timerText;
        private Text _bestText;

        private Text _speedText;
        private Text _vehicleNameText;
        private Image _boostBarFill;
        private Text _boostLabelText;
        private Image _statusPillImg;
        private Text _statusPillText;
        private RectTransform _statusPillRect;

        private CanvasGroup _bannerGroup;
        private RectTransform _bannerRect;
        private Text _bannerText;
        private float _bannerTimer;
        private float _bannerDuration = 1.6f;

        private static readonly Color PanelTint = new Color(0.10f, 0.13f, 0.18f, 0.90f);
        private static readonly Color KeycapTint = new Color(0.18f, 0.22f, 0.29f, 0.92f);
        private static readonly Color InkPrimary = new Color(0.96f, 0.95f, 0.91f, 1f);
        private static readonly Color InkMuted = new Color(0.68f, 0.72f, 0.79f, 1f);
        private static readonly Color InkDark = new Color(0.08f, 0.10f, 0.14f, 1f);
        private static readonly Color GoldTint = new Color(0.97f, 0.80f, 0.24f, 1f);
        private static readonly Color EmeraldTint = new Color(0.32f, 0.82f, 0.54f, 1f);

        private void Awake()
        {
            if (playerCar == null) playerCar = FindFirstObjectByType<ArcadeCarController>();
            if (raceManager == null) raceManager = FindFirstObjectByType<RaceManager>();
            if (titleFont == null) titleFont = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");
            if (bodyFont == null) bodyFont = titleFont;

            BuildCanvasHud();
        }

        private void OnEnable()
        {
            if (playerCar != null) playerCar.OnBannerEvent += ShowBanner;
            if (raceManager != null) raceManager.OnRaceBanner += ShowBanner;
        }

        private void OnDisable()
        {
            if (playerCar != null) playerCar.OnBannerEvent -= ShowBanner;
            if (raceManager != null) raceManager.OnRaceBanner -= ShowBanner;
        }

        private void BuildCanvasHud()
        {
            var canvasGo = new GameObject("DriftlineCanvas");
            canvasGo.transform.SetParent(transform, false);
            var canvas = canvasGo.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            canvas.sortingOrder = 20;

            var scaler = canvasGo.AddComponent<CanvasScaler>();
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = new Vector2(1920f, 1080f);
            scaler.screenMatchMode = CanvasScaler.ScreenMatchMode.MatchWidthOrHeight;
            scaler.matchWidthOrHeight = 0.5f;

            // 1. TOP-LEFT: Race Position, Lap & Timers Card
            var tlCard = CreateSlicedPanel("RaceCard", canvasGo.transform, panelDarkSprite, PanelTint,
                new Vector2(0f, 1f), new Vector2(0f, 1f), new Vector2(0f, 1f),
                new Vector2(28f, -24f), new Vector2(400f, 128f));

            var posBadge = CreateSlicedPanel("PosBadge", tlCard.transform, badgeGoldSprite, Color.white,
                new Vector2(0f, 0.5f), new Vector2(0f, 0.5f), new Vector2(0f, 0.5f),
                new Vector2(18f, 0f), new Vector2(114f, 88f));
            _posBadgeImg = posBadge.GetComponent<Image>();

            _posText = CreateText("PosText", posBadge.transform, "1ST", titleFont, 34, InkDark, TextAnchor.MiddleCenter,
                new Vector2(0f, 0.28f), new Vector2(1f, 1f), Vector2.zero, Vector2.zero, false);
            _posSubText = CreateText("PosSub", posBadge.transform, "OF 3", bodyFont, 15, new Color(0.16f, 0.14f, 0.10f, 0.85f), TextAnchor.MiddleCenter,
                new Vector2(0f, 0.04f), new Vector2(1f, 0.36f), Vector2.zero, Vector2.zero, false);

            _lapText = CreateText("LapText", tlCard.transform, "LAP 1 / 3", titleFont, 24, GoldTint, TextAnchor.MiddleLeft,
                new Vector2(0f, 1f), new Vector2(1f, 1f), new Vector2(148f, -44f), new Vector2(-18f, -14f), true);
            _timerText = CreateText("TimerText", tlCard.transform, "00:00.00", titleFont, 26, InkPrimary, TextAnchor.MiddleLeft,
                new Vector2(0f, 1f), new Vector2(1f, 1f), new Vector2(148f, -82f), new Vector2(-18f, -48f), true);
            _bestText = CreateText("BestText", tlCard.transform, "BEST  --:--.--", bodyFont, 16, InkMuted, TextAnchor.MiddleLeft,
                new Vector2(0f, 1f), new Vector2(1f, 1f), new Vector2(148f, -112f), new Vector2(-18f, -86f), false);

            // 2. BOTTOM-RIGHT: Speedometer & Boost/Drift Cluster
            var brCard = CreateSlicedPanel("SpeedCard", canvasGo.transform, panelDarkSprite, PanelTint,
                new Vector2(1f, 0f), new Vector2(1f, 0f), new Vector2(1f, 0f),
                new Vector2(-28f, 26f), new Vector2(360f, 152f));

            string vehName = playerCar != null && playerCar.handling != null ? playerCar.handling.vehicleName.ToUpperInvariant() : "APEX GT";
            _vehicleNameText = CreateText("VehicleName", brCard.transform, vehName, bodyFont, 15, InkMuted, TextAnchor.MiddleLeft,
                new Vector2(0f, 1f), new Vector2(0.6f, 1f), new Vector2(22f, -34f), new Vector2(0f, -12f), false);

            // Active Drift / Boost / Nitro Ready status badge
            var pill = CreateSlicedPanel("StatusPill", brCard.transform, badgeEmeraldSprite, Color.white,
                new Vector2(1f, 1f), new Vector2(1f, 1f), new Vector2(1f, 1f),
                new Vector2(-18f, -14f), new Vector2(146f, 34f));
            _statusPillImg = pill.GetComponent<Image>();
            _statusPillRect = pill.GetComponent<RectTransform>();
            _statusPillText = CreateText("StatusText", pill.transform, "NITRO READY", bodyFont, 14, InkDark, TextAnchor.MiddleCenter,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero, false);

            _speedText = CreateText("SpeedNum", brCard.transform, "0", titleFont, 58, InkPrimary, TextAnchor.MiddleRight,
                new Vector2(0f, 0.34f), new Vector2(0.72f, 0.80f), new Vector2(16f, 0f), new Vector2(-4f, 0f), true);
            CreateText("SpeedUnit", brCard.transform, "KM/H", titleFont, 20, GoldTint, TextAnchor.LowerLeft,
                new Vector2(0.74f, 0.39f), new Vector2(1f, 0.74f), Vector2.zero, new Vector2(-16f, 0f), false);

            // Boost / Drift Charge Progress Bar (Kenney slide_horizontal_grey + slide_horizontal_color)
            var barBg = CreateSlicedPanel("BoostBarBg", brCard.transform, barBgSprite, new Color(0.24f, 0.28f, 0.35f, 0.95f),
                new Vector2(0f, 0f), new Vector2(1f, 0f), new Vector2(0.5f, 0f),
                new Vector2(0f, 22f), new Vector2(-40f, 24f));
            var barBgRect = barBg.GetComponent<RectTransform>();
            barBgRect.offsetMin = new Vector2(20f, 22f);
            barBgRect.offsetMax = new Vector2(-20f, 46f);

            var fillGo = new GameObject("BoostBarFill");
            fillGo.transform.SetParent(barBg.transform, false);
            var fillRect = fillGo.AddComponent<RectTransform>();
            fillRect.anchorMin = Vector2.zero;
            fillRect.anchorMax = Vector2.one;
            fillRect.offsetMin = new Vector2(3f, 3f);
            fillRect.offsetMax = new Vector2(-3f, -3f);
            _boostBarFill = fillGo.AddComponent<Image>();
            _boostBarFill.sprite = barFillGoldSprite != null ? barFillGoldSprite : barBgSprite;
            _boostBarFill.type = Image.Type.Filled;
            _boostBarFill.fillMethod = Image.FillMethod.Horizontal;
            _boostBarFill.fillOrigin = (int)Image.OriginHorizontal.Left;
            _boostBarFill.fillAmount = 1f;

            _boostLabelText = CreateText("BoostLabel", brCard.transform, "NITRO", bodyFont, 12, InkMuted, TextAnchor.MiddleLeft,
                new Vector2(0f, 0f), new Vector2(1f, 0f), new Vector2(22f, 4f), new Vector2(-22f, 20f), false);

            // 3. TOP-CENTER: Dynamic Event Banner (3-2-1-GO!, DRIFT TURBO!, FINAL LAP!, FINISH!)
            var banner = CreateSlicedPanel("EventBanner", canvasGo.transform, panelDarkSprite, new Color(0.08f, 0.11f, 0.16f, 0.94f),
                new Vector2(0.5f, 1f), new Vector2(0.5f, 1f), new Vector2(0.5f, 1f),
                new Vector2(0f, -30f), new Vector2(540f, 72f));
            _bannerGroup = banner.AddComponent<CanvasGroup>();
            _bannerGroup.alpha = 0f;
            _bannerRect = banner.GetComponent<RectTransform>();

            if (chevronSprite != null)
            {
                var leftChev = new GameObject("ChevronL").AddComponent<Image>();
                leftChev.transform.SetParent(banner.transform, false);
                leftChev.sprite = chevronSprite;
                var lr = leftChev.rectTransform;
                lr.anchorMin = new Vector2(0f, 0.5f);
                lr.anchorMax = new Vector2(0f, 0.5f);
                lr.anchoredPosition = new Vector2(32f, 0f);
                lr.sizeDelta = new Vector2(26f, 26f);

                var rightChev = new GameObject("ChevronR").AddComponent<Image>();
                rightChev.transform.SetParent(banner.transform, false);
                rightChev.sprite = chevronSprite;
                var rr = rightChev.rectTransform;
                rr.anchorMin = new Vector2(1f, 0.5f);
                rr.anchorMax = new Vector2(1f, 0.5f);
                rr.anchoredPosition = new Vector2(-32f, 0f);
                rr.sizeDelta = new Vector2(26f, 26f);
                rr.localScale = new Vector3(-1f, 1f, 1f);
            }

            _bannerText = CreateText("BannerText", banner.transform, "", titleFont, 26, GoldTint, TextAnchor.MiddleCenter,
                Vector2.zero, Vector2.one, new Vector2(54f, 4f), new Vector2(-54f, -4f), true);

            // 4. BOTTOM-LEFT: Kenney Keycap Controls Strip (auto-fitted so hints never overflow the pill)
            var ctrlBar = CreateSlicedPanel("ControlsStrip", canvasGo.transform, panelDarkSprite, new Color(0.09f, 0.11f, 0.16f, 0.84f),
                new Vector2(0f, 0f), new Vector2(0f, 0f), new Vector2(0f, 0f),
                new Vector2(28f, 26f), new Vector2(640f, 48f));

            var hlg = ctrlBar.AddComponent<HorizontalLayoutGroup>();
            hlg.padding = new RectOffset(16, 18, 9, 9);
            hlg.spacing = 14f;
            hlg.childAlignment = TextAnchor.MiddleLeft;
            hlg.childControlWidth = false;
            hlg.childControlHeight = false;
            hlg.childForceExpandWidth = false;
            hlg.childForceExpandHeight = false;

            var csf = ctrlBar.AddComponent<ContentSizeFitter>();
            csf.horizontalFit = ContentSizeFitter.FitMode.PreferredSize;
            csf.verticalFit = ContentSizeFitter.FitMode.PreferredSize;

            AddKeycapHint(ctrlBar.transform, "WASD", "DRIVE", 64f, 54f);
            AddKeycapHint(ctrlBar.transform, "SHIFT", "DRIFT", 66f, 52f);
            AddKeycapHint(ctrlBar.transform, "SPACE", "BOOST", 72f, 58f);
            AddKeycapHint(ctrlBar.transform, "R", "RESET", 32f, 52f);
            AddKeycapHint(ctrlBar.transform, "F10", "SNAP", 44f, 48f);
        }

        private void AddKeycapHint(Transform parent, string keyLabel, string actionLabel, float keyW, float actW)
        {
            float totalW = keyW + actW + 8f;
            var group = new GameObject($"Hint_{keyLabel}");
            group.transform.SetParent(parent, false);
            var gr = group.AddComponent<RectTransform>();
            gr.sizeDelta = new Vector2(totalW, 30f);

            var le = group.AddComponent<LayoutElement>();
            le.minWidth = totalW;
            le.preferredWidth = totalW;
            le.minHeight = 30f;
            le.preferredHeight = 30f;

            var cap = CreateSlicedPanel("Key", group.transform, keycapSprite, KeycapTint,
                new Vector2(0f, 0.5f), new Vector2(0f, 0.5f), new Vector2(0f, 0.5f),
                Vector2.zero, new Vector2(keyW, 28f));
            CreateText("KeyText", cap.transform, keyLabel, titleFont, 12, InkPrimary, TextAnchor.MiddleCenter,
                Vector2.zero, Vector2.one, Vector2.zero, Vector2.zero, false);

            CreateText("ActionText", group.transform, actionLabel, bodyFont, 13, InkMuted, TextAnchor.MiddleLeft,
                new Vector2(0f, 0f), new Vector2(1f, 1f), new Vector2(keyW + 8f, 0f), Vector2.zero, false);
        }

        private GameObject CreateSlicedPanel(string name, Transform parent, Sprite sprite, Color tint,
            Vector2 anchorMin, Vector2 anchorMax, Vector2 pivot, Vector2 pos, Vector2 size)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            var rt = go.AddComponent<RectTransform>();
            rt.anchorMin = anchorMin;
            rt.anchorMax = anchorMax;
            rt.pivot = pivot;
            rt.anchoredPosition = pos;
            rt.sizeDelta = size;

            var img = go.AddComponent<Image>();
            img.sprite = sprite;
            img.color = tint;
            img.type = sprite != null ? Image.Type.Sliced : Image.Type.Simple;
            return go;
        }

        private Text CreateText(string name, Transform parent, string content, Font font, int fontSize,
            Color color, TextAnchor alignment, Vector2 anchorMin, Vector2 anchorMax, Vector2 offsetMin, Vector2 offsetMax, bool withShadow)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            var rt = go.AddComponent<RectTransform>();
            rt.anchorMin = anchorMin;
            rt.anchorMax = anchorMax;
            rt.offsetMin = offsetMin;
            rt.offsetMax = offsetMax;

            var txt = go.AddComponent<Text>();
            txt.text = content;
            txt.font = font;
            txt.fontSize = fontSize;
            txt.color = color;
            txt.alignment = alignment;
            txt.horizontalOverflow = HorizontalWrapMode.Overflow;
            txt.verticalOverflow = VerticalWrapMode.Overflow;

            if (withShadow)
            {
                var sh = go.AddComponent<Shadow>();
                sh.effectColor = new Color(0f, 0f, 0f, 0.65f);
                sh.effectDistance = new Vector2(1.5f, -1.5f);
            }
            return txt;
        }

        public void ShowBanner(string message)
        {
            if (_bannerText == null) return;
            _bannerText.text = message;
            _bannerDuration = message.Contains("FINISH") ? 6.0f : (message.Length <= 3 ? 0.55f : 1.75f);
            _bannerTimer = _bannerDuration;
        }

        private void Update()
        {
            if (raceManager != null)
            {
                int pos = raceManager.RacePosition;
                _posText.text = RaceManager.FormatOrdinal(pos);
                _posSubText.text = $"OF {raceManager.TotalRacers}";
                if (_posBadgeImg != null)
                {
                    _posBadgeImg.sprite = pos == 1
                        ? (badgeGoldSprite ?? _posBadgeImg.sprite)
                        : pos == 2
                            ? (badgeEmeraldSprite ?? _posBadgeImg.sprite)
                            : (badgeRedSprite ?? _posBadgeImg.sprite);
                }
                _lapText.text = $"LAP {raceManager.CurrentLap} / {raceManager.TotalLaps}";
                _timerText.text = RaceManager.FormatTime(raceManager.CurrentLapTime);
                _bestText.text = $"BEST  {RaceManager.FormatTime(raceManager.BestLapTime)}";
            }

            if (playerCar != null)
            {
                _speedText.text = Mathf.RoundToInt(playerCar.SpeedKmh).ToString();

                if (playerCar.IsBoosting)
                {
                    _boostBarFill.sprite = barFillEmeraldSprite != null ? barFillEmeraldSprite : _boostBarFill.sprite;
                    _boostBarFill.fillAmount = playerCar.BoostNormalized;
                    _boostLabelText.text = "BOOST ACTIVE";
                    _statusPillImg.sprite = badgeEmeraldSprite != null ? badgeEmeraldSprite : _statusPillImg.sprite;
                    _statusPillImg.color = Color.white;
                    _statusPillText.text = "BOOST!";
                    _statusPillText.color = InkDark;
                    float pulse = 1.0f + Mathf.Sin(Time.unscaledTime * 16f) * 0.045f;
                    _statusPillRect.localScale = new Vector3(pulse, pulse, 1f);
                }
                else if (playerCar.IsDrifting)
                {
                    _boostBarFill.sprite = barFillGoldSprite != null ? barFillGoldSprite : _boostBarFill.sprite;
                    _boostBarFill.fillAmount = playerCar.DriftChargeNormalized;
                    _boostLabelText.text = playerCar.DriftChargeNormalized >= 0.45f ? "RELEASE FOR DRIFT TURBO!" : "DRIFT CHARGING";
                    _statusPillImg.sprite = badgeGoldSprite != null ? badgeGoldSprite : _statusPillImg.sprite;
                    _statusPillImg.color = Color.white;
                    _statusPillText.text = playerCar.DriftChargeNormalized >= 0.45f ? "TURBO READY" : "DRIFTING";
                    _statusPillText.color = InkDark;
                    _statusPillRect.localScale = Vector3.one * (1.0f + playerCar.DriftChargeNormalized * 0.05f);
                }
                else
                {
                    float ready = playerCar.BoostReadyNormalized;
                    _boostBarFill.sprite = ready >= 0.99f && barFillEmeraldSprite != null ? barFillEmeraldSprite : (barFillGoldSprite ?? _boostBarFill.sprite);
                    _boostBarFill.fillAmount = ready;
                    _boostLabelText.text = ready >= 0.99f ? "NITRO READY  [SPACE]" : "NITRO RECHARGING";
                    _statusPillImg.sprite = ready >= 0.99f ? (badgeEmeraldSprite ?? _statusPillImg.sprite) : (panelDarkSprite ?? _statusPillImg.sprite);
                    _statusPillImg.color = ready >= 0.99f ? Color.white : new Color(0.24f, 0.28f, 0.35f, 0.9f);
                    _statusPillText.text = ready >= 0.99f ? "NITRO READY" : "CHARGING";
                    _statusPillText.color = ready >= 0.99f ? InkDark : InkMuted;
                    _statusPillRect.localScale = Vector3.one;
                }
            }

            if (_bannerGroup != null)
            {
                if (_bannerTimer > 0f)
                {
                    _bannerTimer = Mathf.Max(0f, _bannerTimer - Time.unscaledDeltaTime);
                    float elapsed = _bannerDuration - _bannerTimer;
                    float fadeIn = Mathf.Clamp01(elapsed / 0.14f);
                    float fadeOut = Mathf.Clamp01(_bannerTimer / 0.28f);
                    _bannerGroup.alpha = Mathf.Min(fadeIn, fadeOut);
                    float pop = Mathf.Lerp(1.12f, 1.0f, Mathf.Clamp01(elapsed / 0.18f));
                    _bannerRect.localScale = new Vector3(pop, pop, 1f);
                }
                else
                {
                    _bannerGroup.alpha = 0f;
                }
            }
        }
    }
}
