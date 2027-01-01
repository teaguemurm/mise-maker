using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Audio;
using Microsoft.Xna.Framework.Graphics;
using Microsoft.Xna.Framework.Input;

namespace Hexbound;

public sealed class HexboundGame : Game
{
    private readonly GraphicsDeviceManager _graphics;
    private readonly string _root;
    private readonly MiseBridge _bridge = new();
    private readonly TacticsEngine _engine = new();
    private readonly Random _rng = new();

    private SpriteBatch _spriteBatch = null!;
    private RenderTarget2D _captureTarget = null!;
    private BitmapFont _font = null!;
    private Texture2D _pixel = null!;
    private Texture2D _hexTopTex = null!;
    private Texture2D _hexSkirtTex = null!;
    private Texture2D _hexBorderTex = null!;
    private Texture2D _squareTopTex = null!;
    private Texture2D _circleSoftTex = null!;
    private Texture2D _bgVignetteTex = null!;

    private readonly Dictionary<string, Texture2D> _textures = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, SoundEffect> _sounds = new(StringComparer.OrdinalIgnoreCase);

    private int _boardIndex;
    private readonly string[] _boardPaths = ["boards/bridge_ambush.json", "boards/vault_puzzle.json"];
    private string? _selectedUnitId;
    private int _selectedCardIndex = -1; // -1 = unit move/basic attack mode
    private GridPos? _hoveredCell;
    private int _hoveredCardIndex = -1;

    private bool _paused;
    private int _stepFrames;
    private bool _showDebugOverlay;
    private bool _godMode;
    private bool _pendingCapture;
    private bool _pendingCapturePaused;
    private readonly bool _captureViewsMode;
    private int _captureViewsFrames;

    // Enemy turn beat sequencer
    private bool _enemyTurnActive;
    private readonly Queue<string> _enemyQueue = new();
    private float _enemyBeatTimer;

    // Visual polish state
    private float _elapsed;
    private float _shakeTimer;
    private float _shakeMag;
    private string _toastText = "";
    private float _toastTimer;
    private readonly Dictionary<string, Vector2> _unitVisualPos = new();
    private readonly Dictionary<string, float> _unitFlashTimer = new();
    private readonly List<FloatingText> _popups = [];
    private readonly List<Particle> _particles = [];
    private readonly List<ProjectileVfx> _projectiles = [];
    private readonly List<AmbientMote> _motes = [];

    private KeyboardState _prevKb;
    private MouseState _prevMouse;

    private const int ScreenW = 1200;
    private const int ScreenH = 720;
    private const int TopBarH = 54;
    private const int BoardAreaW = 876;
    private const int HintBarY = 546;
    private const int HintBarH = 28;
    private const int DockY = 574;
    private const int DockH = ScreenH - DockY;
    private const float HexRadius = 38f;

    private sealed class FloatingText
    {
        public Vector2 Pos;
        public string Text = "";
        public Color Color;
        public float Life;
        public float MaxLife;
        public int Scale = 2;
    }

    private sealed class Particle
    {
        public Vector2 Pos;
        public Vector2 Vel;
        public Color Color;
        public float Size;
        public float Life;
        public float MaxLife;
    }

    private sealed class ProjectileVfx
    {
        public Vector2 From;
        public Vector2 To;
        public Color Color;
        public float T;
        public float Duration;
    }

    private sealed class AmbientMote
    {
        public Vector2 Pos;
        public float SpeedY;
        public float DriftPhase;
        public float Size;
        public Color Color;
    }

    public HexboundGame(bool captureViewsMode = false)
    {
        _captureViewsMode = captureViewsMode;
        _root = HexboundDataLoader.ResolveWorkspaceRoot();
        _graphics = new GraphicsDeviceManager(this)
        {
            PreferredBackBufferWidth = ScreenW,
            PreferredBackBufferHeight = ScreenH,
        };
        IsMouseVisible = true;
        Window.Title = "Hexbound — Tactical Card Skirmish (C# + MonoGame)";
    }

    protected override void Initialize()
    {
        base.Initialize();
        _bridge.StartLiveSync();
        for (var i = 0; i < 28; i++)
        {
            _motes.Add(new AmbientMote
            {
                Pos = new Vector2(_rng.Next(0, BoardAreaW), _rng.Next(TopBarH, HintBarY)),
                SpeedY = 6f + (float)_rng.NextDouble() * 14f,
                DriftPhase = (float)_rng.NextDouble() * MathF.Tau,
                Size = 2f + (float)_rng.NextDouble() * 2.5f,
                Color = i % 3 == 0 ? new Color(88, 209, 235, 55) : new Color(240, 180, 65, 50),
            });
        }
        Console.WriteLine("[Hexbound] Window ready (C# + MonoGame DesktopGL)");
    }

    protected override void LoadContent()
    {
        _spriteBatch = new SpriteBatch(GraphicsDevice);
        _captureTarget = new RenderTarget2D(GraphicsDevice, ScreenW, ScreenH);
        _font = new BitmapFont(GraphicsDevice);

        _pixel = new Texture2D(GraphicsDevice, 1, 1);
        _pixel.SetData([Color.White]);

        LoadRawAssets();

        _textures.TryGetValue("textures/hex_stone.png", out var stoneTex);
        _hexTopTex = BuildTexturedHexTile(GraphicsDevice, 78, stoneTex);
        _hexSkirtTex = BuildPointyHexMask(GraphicsDevice, 78, solidFill: true, borderOnly: false);
        _hexBorderTex = BuildPointyHexMask(GraphicsDevice, 78, solidFill: false, borderOnly: true);
        _squareTopTex = BuildTexturedSquareTile(GraphicsDevice, 66, stoneTex);
        _circleSoftTex = BuildRadialGlowTexture(GraphicsDevice, 64);
        _bgVignetteTex = BuildVignetteTexture(GraphicsDevice, 256, 160);

        ReloadData();
    }

    private void LoadRawAssets()
    {
        foreach (var rel in new[]
        {
            "units/vanguard.png",
            "units/arcanist.png",
            "units/skirmisher.png",
            "cards/ember_lance.png",
            "cards/gale_step.png",
            "cards/iron_aegis.png",
            "textures/hex_stone.png",
        })
        {
            var full = Path.Combine(_root, "assets", rel);
            if (!File.Exists(full)) continue;
            using var fs = File.OpenRead(full);
            _textures[rel] = Texture2D.FromStream(GraphicsDevice, fs);
        }

        foreach (var rel in new[] { "audio/hex_move.wav", "audio/card_play.wav", "audio/attack_hit.wav" })
        {
            var full = Path.Combine(_root, "assets", rel);
            if (!File.Exists(full)) continue;
            using var fs = File.OpenRead(full);
            _sounds[rel] = SoundEffect.FromStream(fs);
        }
    }

    private void ReloadData()
    {
        var board = HexboundDataLoader.LoadBoard(_root, _boardPaths[_boardIndex]);
        var units = HexboundDataLoader.LoadUnits(_root).Units;
        var cards = HexboundDataLoader.LoadCards(_root).Cards;
        var rules = HexboundDataLoader.LoadRules(_root);

        _engine.Initialize(board, units, cards, rules);
        _selectedCardIndex = -1;
        _enemyTurnActive = false;
        _enemyQueue.Clear();
        _popups.Clear();
        _particles.Clear();
        _projectiles.Clear();
        _unitVisualPos.Clear();
        _unitFlashTimer.Clear();

        foreach (var u in _engine.Units)
        {
            _unitVisualPos[u.Id] = CellCenter(u.Col, u.Row);
        }

        _selectedUnitId = _engine.Units.FirstOrDefault(u => u.Alive && u.IsAlly)?.Id;
        Window.Title = $"Hexbound — {_engine.Board.Name} · Tab Switch Board · Space End Turn · R Reset · \\ Capture";
    }

    private void ShowToast(string msg)
    {
        _toastText = msg;
        _toastTimer = 2.4f;
    }

    protected override void Update(GameTime gameTime)
    {
        var dt = MathF.Min(0.05f, (float)gameTime.ElapsedGameTime.TotalSeconds);
        _elapsed += dt;
        _bridge.RecordFrameMs(gameTime.ElapsedGameTime.TotalMilliseconds, gameTime.TotalGameTime.TotalSeconds, _engine.Board.Id);
        _bridge.PushLiveState(_paused, _showDebugOverlay, _godMode, gameTime.TotalGameTime.TotalSeconds, _engine.Board.Id);

        if (_captureViewsMode)
        {
            _captureViewsFrames++;
            if (_captureViewsFrames == 6)
            {
                _pendingCapture = true;
                _pendingCapturePaused = false;
            }
            else if (_captureViewsFrames >= 12)
            {
                Exit();
                return;
            }
        }

        while (_bridge.TryDequeueEvent(out var ev))
        {
            if (ev.Type == "data_saved")
            {
                ReloadData();
            }
            else if (ev.Type == "live_command" && !string.IsNullOrEmpty(ev.Method))
            {
                if (ev.Method == "mise/set_debug")
                {
                    if (ev.Paused.HasValue) _paused = ev.Paused.Value;
                    if (ev.ShowGizmos.HasValue) _showDebugOverlay = ev.ShowGizmos.Value;
                    if (ev.GodMode.HasValue) _godMode = ev.GodMode.Value;
                    ShowToast(_paused ? "Paused via Mise Maker" : _godMode ? "Invincible allies ON" : _showDebugOverlay ? "Debug overlays ON" : "Live debug updated");
                }
                else if (ev.Method == "mise/step_frame")
                {
                    _paused = true;
                    _stepFrames += Math.Max(1, ev.Frames ?? 1);
                    ShowToast("Stepped +1 frame");
                }
                else if (ev.Method == "mise/refill_vitals")
                {
                    foreach (var u in _engine.Units.Where(x => x.IsAlly && x.Alive)) u.Hp = u.MaxHp;
                    ShowToast("Allied squad healed");
                }
                else if (ev.Method is "mise/respawn_enemies" or "mise/reload_data")
                {
                    ReloadData();
                    ShowToast($"Reset encounter: {_engine.Board.Name}");
                }
                else if (ev.Method == "mise/jump_to")
                {
                    if (ev.Checkpoint == "opening_turn")
                    {
                        ReloadData();
                    }
                    else if (ev.Checkpoint == "mid_skirmish")
                    {
                        ReloadData();
                        foreach (var u in _engine.Units.Where(x => !x.IsAlly && x.Alive))
                            u.Hp = Math.Max(1, u.MaxHp / 2);
                    }
                    _paused = false;
                    ShowToast($"Verify Jump: {ev.Label ?? ev.Checkpoint ?? _engine.Board.Name}");
                }
                _bridge.PushLiveState(_paused, _showDebugOverlay, _godMode, gameTime.TotalGameTime.TotalSeconds, _engine.Board.Id, force: true);
            }
            else if (ev.Type == "transform" && !string.IsNullOrEmpty(ev.EntityId))
            {
                var u = _engine.Units.FirstOrDefault(x => x.Id == ev.EntityId);
                if (u is not null)
                {
                    if (ev.Col.HasValue) u.Col = Math.Clamp(ev.Col.Value, 0, _engine.Board.Cols - 1);
                    if (ev.Row.HasValue) u.Row = Math.Clamp(ev.Row.Value, 0, _engine.Board.Rows - 1);
                    ShowToast($"Live sync: {u.Name} -> ({u.Col},{u.Row})");
                }
            }
        }

        var kb = Keyboard.GetState();
        var mouse = Mouse.GetState();

        if (JustPressed(kb, Keys.Escape))
        {
            if (_selectedCardIndex >= 0) _selectedCardIndex = -1;
            else Exit();
        }
        if (JustPressed(kb, Keys.R)) { ReloadData(); ShowToast($"Reloaded {_engine.Board.Name}"); }
        if (JustPressed(kb, Keys.Tab))
        {
            _boardIndex = (_boardIndex + 1) % _boardPaths.Length;
            ReloadData();
            ShowToast($"Switched to {_engine.Board.Name}");
        }
        if (JustPressed(kb, Keys.OemPipe) || JustPressed(kb, Keys.OemBackslash))
        {
            _pendingCapture = true;
            _pendingCapturePaused = false;
        }
        if (JustPressed(kb, Keys.F10))
        {
            _paused = !_paused;
            _pendingCapture = true;
            _pendingCapturePaused = _paused;
        }

        UpdateHoverState(mouse.X, mouse.Y);

        var shouldTick = !_paused;
        if (_paused && _stepFrames > 0)
        {
            _stepFrames--;
            shouldTick = true;
        }
        if (shouldTick)
        {
            if (_godMode)
            {
                foreach (var u in _engine.Units.Where(x => x.IsAlly && x.Alive)) u.Hp = u.MaxHp;
            }
            UpdateVfx(dt);

            if (_enemyTurnActive)
            {
                UpdateEnemyTurn(dt);
            }
            else if (_engine.Status == MatchStatus.Playing)
            {
                // Card hotkeys 1-4
                Keys[] cardKeys = [Keys.D1, Keys.D2, Keys.D3, Keys.D4];
                for (var i = 0; i < cardKeys.Length && i < _engine.Hand.Count; i++)
                {
                    if (JustPressed(kb, cardKeys[i])) ToggleSelectCard(i);
                }

                if (JustPressed(kb, Keys.Space)) BeginEnemyTurn();

                if (mouse.RightButton == ButtonState.Pressed && _prevMouse.RightButton == ButtonState.Released)
                {
                    _selectedCardIndex = -1;
                }
            }

            if (mouse.LeftButton == ButtonState.Pressed && _prevMouse.LeftButton == ButtonState.Released)
            {
                HandleLeftClick(mouse.X, mouse.Y);
            }
        }

        _prevKb = kb;
        _prevMouse = mouse;
        base.Update(gameTime);
    }

    private void UpdateHoverState(int mx, int my)
    {
        _hoveredCardIndex = -1;
        for (var i = 0; i < _engine.Hand.Count; i++)
        {
            if (GetCardRect(i, hovered: false).Contains(mx, my))
            {
                _hoveredCardIndex = i;
                break;
            }
        }

        _hoveredCell = null;
        if (my > TopBarH && my < HintBarY && mx < BoardAreaW)
        {
            var pickR = _engine.Board.GridType == "square" ? 33f : HexRadius * 0.90f;
            var bestDist = float.MaxValue;
            for (var r = 0; r < _engine.Board.Rows; r++)
            {
                for (var c = 0; c < _engine.Board.Cols; c++)
                {
                    var d = Vector2.Distance(CellCenter(c, r), new Vector2(mx, my));
                    if (d <= pickR && d < bestDist)
                    {
                        bestDist = d;
                        _hoveredCell = new GridPos(c, r);
                    }
                }
            }
        }
    }

    private Rectangle GetSwitchBoardBtnRect() => new(ScreenW - 294, 10, 134, 34);
    private Rectangle GetEndTurnBtnRect() => new(ScreenW - 148, 10, 134, 34);
    private Rectangle GetModalReplayRect() => new(ScreenW / 2 - 156, ScreenH / 2 + 46, 146, 38);
    private Rectangle GetModalNextBoardRect() => new(ScreenW / 2 + 10, ScreenH / 2 + 46, 146, 38);

    private Rectangle GetCardRect(int index, bool hovered)
    {
        const int cardW = 192;
        const int cardH = 122;
        const int gap = 16;
        var count = Math.Max(1, _engine.Hand.Count);
        var totalW = count * cardW + (count - 1) * gap;
        var startX = (BoardAreaW - totalW) / 2;
        var lift = (hovered || index == _selectedCardIndex) ? 10 : 0;
        return new Rectangle(startX + index * (cardW + gap), DockY + 14 - lift, cardW, cardH);
    }

    private void ToggleSelectCard(int idx)
    {
        if (idx < 0 || idx >= _engine.Hand.Count) return;
        var card = _engine.Hand[idx];
        var sel = _engine.GetUnit(_selectedUnitId);
        if (sel is null || !sel.IsAlly)
        {
            sel = _engine.Units.FirstOrDefault(u => u.Alive && u.IsAlly && !u.HasActed)
                ?? _engine.Units.FirstOrDefault(u => u.Alive && u.IsAlly);
            _selectedUnitId = sel?.Id;
        }
        if (sel is null) return;

        if (_selectedCardIndex == idx)
        {
            _selectedCardIndex = -1;
            return;
        }
        if (sel.HasActed)
        {
            ShowToast($"{sel.Name} already acted this turn - pick another ally or End Turn.");
            return;
        }
        if (_engine.Energy < card.Cost)
        {
            ShowToast($"Need {card.Cost} Energy for {card.Name} (have {_engine.Energy}).");
            return;
        }

        _selectedCardIndex = idx;
        PlaySfx("audio/card_play.wav", 0.08f);
    }

    private void HandleLeftClick(int mx, int my)
    {
        // Victory / Defeat modal buttons
        if (_engine.Status != MatchStatus.Playing)
        {
            if (GetModalReplayRect().Contains(mx, my))
            {
                ReloadData();
                return;
            }
            if (GetModalNextBoardRect().Contains(mx, my))
            {
                _boardIndex = (_boardIndex + 1) % _boardPaths.Length;
                ReloadData();
                return;
            }
            return;
        }

        // Top bar buttons
        if (GetSwitchBoardBtnRect().Contains(mx, my))
        {
            _boardIndex = (_boardIndex + 1) % _boardPaths.Length;
            ReloadData();
            return;
        }
        if (!_enemyTurnActive && GetEndTurnBtnRect().Contains(mx, my))
        {
            BeginEnemyTurn();
            return;
        }
        if (_enemyTurnActive) return;

        // Card dock click
        if (my >= DockY - 12)
        {
            for (var i = 0; i < _engine.Hand.Count; i++)
            {
                if (GetCardRect(i, hovered: i == _hoveredCardIndex).Contains(mx, my))
                {
                    ToggleSelectCard(i);
                    return;
                }
            }
            _selectedCardIndex = -1;
            return;
        }

        // Grid click
        if (_hoveredCell is not { } cell) return;
        var sel = _engine.GetUnit(_selectedUnitId);

        // 1. Card targeting mode
        if (_selectedCardIndex >= 0 && _selectedCardIndex < _engine.Hand.Count && sel is not null && sel.IsAlly)
        {
            var card = _engine.Hand[_selectedCardIndex];
            var targets = _engine.GetCardTargets(sel, card);
            if (targets.Contains(cell))
            {
                var evs = _engine.CastCard(sel, card, cell);
                ApplyTacticalEvents(evs);
                _selectedCardIndex = -1;
                AutoAdvanceSelectionIfExhausted();
                return;
            }
            // Clicking another ally switches caster cleanly
            var clickedAlly = _engine.GetUnitAt(cell.Col, cell.Row);
            if (clickedAlly is not null && clickedAlly.IsAlly)
            {
                _selectedUnitId = clickedAlly.Id;
                PlaySfx("audio/card_play.wav", -0.05f);
                return;
            }
            _selectedCardIndex = -1;
            ShowToast("Target out of range - card cancelled.");
            return;
        }

        // 2. Unit selection / Move / Basic Attack
        var clicked = _engine.GetUnitAt(cell.Col, cell.Row);
        if (clicked is not null && clicked.IsAlly)
        {
            _selectedUnitId = clicked.Id;
            PlaySfx("audio/card_play.wav", -0.05f);
            return;
        }

        if (sel is not null && sel.IsAlly)
        {
            // Basic attack on clicked enemy in range
            if (clicked is not null && !clicked.IsAlly)
            {
                var atkTargets = _engine.GetBasicAttackTargets(sel);
                if (atkTargets.Contains(cell))
                {
                    var evs = _engine.PerformBasicAttack(sel, clicked);
                    ApplyTacticalEvents(evs);
                    AutoAdvanceSelectionIfExhausted();
                    return;
                }
                ShowToast($"{clicked.Name} is out of {sel.Name}'s attack range ({sel.AttackRange}).");
                return;
            }

            // Move to reachable tile
            var moveTargets = _engine.GetReachableMoves(sel);
            if (moveTargets.Contains(cell))
            {
                var evs = _engine.MoveUnit(sel, cell);
                ApplyTacticalEvents(evs);
                return;
            }

            if (sel.HasMoved)
            {
                ShowToast($"{sel.Name} already moved - attack, play a card, or End Turn [Space].");
            }
            else if (!_engine.IsPassable(cell.Col, cell.Row))
            {
                ShowToast($"{_engine.GetTerrainLabel(cell.Col, cell.Row)} is impassable.");
            }
            else
            {
                ShowToast($"Too far for {sel.Name} (Move range: {sel.MoveRange}).");
            }
        }
    }

    private void AutoAdvanceSelectionIfExhausted()
    {
        var cur = _engine.GetUnit(_selectedUnitId);
        if (cur is not null && cur.Alive && (!cur.HasMoved || !cur.HasActed)) return;
        var next = _engine.Units.FirstOrDefault(u => u.Alive && u.IsAlly && (!u.HasMoved || !u.HasActed));
        if (next is not null) _selectedUnitId = next.Id;
    }

    private void BeginEnemyTurn()
    {
        if (_engine.Status != MatchStatus.Playing || _enemyTurnActive) return;
        _selectedCardIndex = -1;
        _enemyQueue.Clear();
        foreach (var e in _engine.Units.Where(u => u.Alive && !u.IsAlly))
        {
            e.HasMoved = false;
            e.HasActed = false;
            _enemyQueue.Enqueue(e.Id);
        }
        _enemyTurnActive = true;
        _enemyBeatTimer = 0.22f;
        ShowToast("Enemy Turn...");
    }

    private void UpdateEnemyTurn(float dt)
    {
        _enemyBeatTimer -= dt;
        if (_enemyBeatTimer > 0f) return;

        while (_enemyQueue.Count > 0)
        {
            var eid = _enemyQueue.Dequeue();
            var enemy = _engine.GetUnit(eid);
            if (enemy is null || !enemy.Alive) continue;

            var evs = _engine.StepSingleEnemyAi(enemy);
            ApplyTacticalEvents(evs);
            _enemyBeatTimer = evs.Count > 0 ? 0.42f : 0.12f;
            if (_engine.Status != MatchStatus.Playing)
            {
                _enemyTurnActive = false;
                _enemyQueue.Clear();
            }
            return;
        }

        _enemyTurnActive = false;
        var turnEvents = _engine.BeginNextPlayerTurn();
        ApplyTacticalEvents(turnEvents);
        if (_engine.Status == MatchStatus.Playing)
        {
            _selectedUnitId = _engine.Units.FirstOrDefault(u => u.Alive && u.IsAlly)?.Id;
            ShowToast($"Turn {_engine.TurnNumber} - Energy refreshed ({_engine.Energy}/{_engine.MaxEnergy})");
        }
    }

    private void ApplyTacticalEvents(List<TacticalEvent> events)
    {
        foreach (var ev in events)
        {
            var fromP = CellCenter(ev.From.Col, ev.From.Row);
            var toP = CellCenter(ev.To.Col, ev.To.Row);

            switch (ev.Kind)
            {
                case "move":
                    PlaySfx("audio/hex_move.wav", (float)(_rng.NextDouble() * 0.14 - 0.07));
                    SpawnBurst(toP, new Color(88, 209, 235), 7, 55f);
                    break;
                case "dash":
                    PlaySfx("audio/card_play.wav", 0.16f);
                    _projectiles.Add(new ProjectileVfx { From = fromP, To = toP, Color = new Color(92, 236, 198), Duration = 0.22f });
                    SpawnBurst(toP, new Color(92, 236, 198), 16, 110f);
                    SpawnPopup(toP + new Vector2(0, -28), ev.Label, new Color(110, 245, 210), 2);
                    break;
                case "attack":
                    PlaySfx("audio/attack_hit.wav", (float)(_rng.NextDouble() * 0.14 - 0.07));
                    _projectiles.Add(new ProjectileVfx { From = fromP, To = toP, Color = new Color(255, 200, 90), Duration = 0.18f });
                    SpawnBurst(toP, new Color(255, 115, 90), 14, 105f);
                    SpawnPopup(toP + new Vector2(0, -26), ev.Label, new Color(255, 95, 85), 2);
                    if (ev.TargetId is not null) _unitFlashTimer[ev.TargetId] = 0.22f;
                    TriggerShake(0.14f, 4f);
                    break;
                case "spell":
                    PlaySfx("audio/attack_hit.wav", ev.School == "pyre" ? -0.10f : 0.12f);
                    var col = ev.School == "pyre" ? new Color(255, 130, 45) : new Color(90, 235, 205);
                    _projectiles.Add(new ProjectileVfx { From = fromP, To = toP, Color = col, Duration = 0.22f });
                    SpawnBurst(toP, col, 22, 135f);
                    SpawnPopup(toP + new Vector2(0, -30), ev.Label, new Color(255, 195, 75), 2);
                    if (ev.TargetId is not null) _unitFlashTimer[ev.TargetId] = 0.26f;
                    TriggerShake(0.18f, 6f);
                    break;
                case "shield":
                    PlaySfx("audio/card_play.wav", -0.08f);
                    SpawnBurst(toP, new Color(96, 188, 255), 18, 95f);
                    SpawnPopup(toP + new Vector2(0, -28), ev.Label, new Color(115, 205, 255), 2);
                    break;
                case "rune":
                    PlaySfx("audio/card_play.wav", 0.22f);
                    SpawnBurst(toP, new Color(88, 209, 235), 16, 100f);
                    SpawnPopup(toP + new Vector2(0, -32), ev.Label, new Color(110, 230, 255), 2);
                    break;
                case "hazard":
                    PlaySfx("audio/attack_hit.wav", -0.15f);
                    SpawnBurst(toP, new Color(255, 105, 45), 14, 90f);
                    SpawnPopup(toP + new Vector2(0, -26), ev.Label, new Color(255, 130, 70), 2);
                    if (ev.TargetId is not null) _unitFlashTimer[ev.TargetId] = 0.22f;
                    break;
                case "defeat_unit":
                    SpawnBurst(toP, new Color(248, 81, 73), 26, 140f);
                    TriggerShake(0.20f, 6.5f);
                    ShowToast(ev.Label);
                    break;
                case "objective":
                    PlaySfx("audio/card_play.wav", 0.24f);
                    SpawnBurst(toP, new Color(250, 204, 65), 24, 120f);
                    SpawnPopup(toP + new Vector2(0, -36), ev.Label, new Color(255, 224, 95), 2);
                    break;
            }
        }
    }

    private void UpdateVfx(float dt)
    {
        if (_toastTimer > 0f) _toastTimer = MathF.Max(0f, _toastTimer - dt);
        if (_shakeTimer > 0f) _shakeTimer = MathF.Max(0f, _shakeTimer - dt);

        foreach (var u in _engine.Units.Where(x => x.Alive))
        {
            var target = CellCenter(u.Col, u.Row);
            if (!_unitVisualPos.TryGetValue(u.Id, out var cur))
            {
                _unitVisualPos[u.Id] = target;
            }
            else
            {
                _unitVisualPos[u.Id] = Vector2.Lerp(cur, target, MathF.Min(1f, dt * 14f));
            }
        }

        foreach (var k in _unitFlashTimer.Keys.ToList())
        {
            _unitFlashTimer[k] -= dt;
            if (_unitFlashTimer[k] <= 0f) _unitFlashTimer.Remove(k);
        }

        for (var i = _popups.Count - 1; i >= 0; i--)
        {
            var p = _popups[i];
            p.Life -= dt;
            p.Pos.Y -= 32f * dt;
            if (p.Life <= 0f) _popups.RemoveAt(i);
        }

        for (var i = _particles.Count - 1; i >= 0; i--)
        {
            var p = _particles[i];
            p.Life -= dt;
            p.Pos += p.Vel * dt;
            p.Vel *= 0.92f;
            if (p.Life <= 0f) _particles.RemoveAt(i);
        }

        for (var i = _projectiles.Count - 1; i >= 0; i--)
        {
            var pr = _projectiles[i];
            pr.T += dt / MathF.Max(0.05f, pr.Duration);
            if (pr.T >= 1f) _projectiles.RemoveAt(i);
        }

        foreach (var m in _motes)
        {
            m.Pos.Y -= m.SpeedY * dt;
            m.Pos.X += MathF.Sin(_elapsed * 1.4f + m.DriftPhase) * 9f * dt;
            if (m.Pos.Y < TopBarH - 8)
            {
                m.Pos.Y = HintBarY + 4;
                m.Pos.X = _rng.Next(0, BoardAreaW);
            }
        }
    }

    private void TriggerShake(float duration, float magnitude)
    {
        _shakeTimer = MathF.Max(_shakeTimer, duration);
        _shakeMag = MathF.Max(_shakeMag, magnitude);
    }

    private void SpawnPopup(Vector2 pos, string text, Color color, int scale = 2)
    {
        _popups.Add(new FloatingText { Pos = pos, Text = text, Color = color, Life = 1.05f, MaxLife = 1.05f, Scale = scale });
    }

    private void SpawnBurst(Vector2 origin, Color color, int count, float speed)
    {
        for (var i = 0; i < count; i++)
        {
            var ang = (float)(_rng.NextDouble() * MathF.Tau);
            var spd = speed * (0.35f + (float)_rng.NextDouble() * 0.75f);
            _particles.Add(new Particle
            {
                Pos = origin,
                Vel = new Vector2(MathF.Cos(ang) * spd, MathF.Sin(ang) * spd),
                Color = color,
                Size = 3f + (float)_rng.NextDouble() * 4f,
                Life = 0.28f + (float)_rng.NextDouble() * 0.26f,
                MaxLife = 0.54f,
            });
        }
    }

    private void PlaySfx(string key, float pitch = 0f)
    {
        if (_sounds.TryGetValue(key, out var sfx))
            sfx.Play(0.45f, Math.Clamp(pitch, -0.5f, 0.5f), 0f);
    }

    private bool JustPressed(KeyboardState cur, Keys key) => cur.IsKeyDown(key) && !_prevKb.IsKeyDown(key);

    private Vector2 CellCenter(int col, int row)
    {
        const float playCenterY = TopBarH + (HintBarY - TopBarH) * 0.5f;
        if (_engine.Board.GridType == "square")
        {
            const float cell = 72f;
            var startX = (BoardAreaW - _engine.Board.Cols * cell) * 0.5f + cell * 0.5f;
            var startY = playCenterY - (_engine.Board.Rows - 1) * cell * 0.5f;
            return new Vector2(startX + col * cell, startY + row * cell);
        }

        var w = MathF.Sqrt(3f) * HexRadius;
        var h = 1.5f * HexRadius;
        var gridW = _engine.Board.Cols * w + w * 0.5f;
        var gridH = (_engine.Board.Rows - 1) * h + HexRadius * 2f;
        var offsetX = (row % 2 == 1) ? w * 0.5f : 0f;
        var originX = (BoardAreaW - gridW) * 0.5f + w * 0.5f;
        var originY = playCenterY - gridH * 0.5f + HexRadius;
        return new Vector2(originX + col * w + offsetX, originY + row * h);
    }

    protected override void Draw(GameTime gameTime)
    {
        if (_pendingCapture)
        {
            GraphicsDevice.SetRenderTarget(_captureTarget);
            RenderScene();
            GraphicsDevice.SetRenderTarget(null);

            var meta = new
            {
                captured_at = DateTime.UtcNow.ToString("O"),
                source = "hotkey",
                paused_on_capture = _pendingCapturePaused,
                level_id = _engine.Board.Id,
                turn = _engine.TurnNumber,
                energy = _engine.Energy,
                camera = new { x = ScreenW / 2, y = ScreenH / 2, zoom = 1 },
                viewport = new { width = ScreenW, height = ScreenH },
                entities = _engine.Units.Where(u => u.Alive).Select(e =>
                {
                    var p = CellCenter(e.Col, e.Row);
                    return new { id = e.Id, kind = e.Kind, hp = e.Hp, maxHp = e.MaxHp, x = (int)p.X, y = (int)p.Y };
                }).ToArray(),
            };
            var fileStem = _captureViewsMode ? "hexbound_view" : null;
            var saved = MiseBridge.SavePlaytestCapture(_captureTarget, _root, _pendingCapturePaused, meta, fileStem);
            Console.WriteLine($"[Hexbound] Saved capture -> {saved}");
            ShowToast($"Saved capture -> {Path.GetFileName(saved)}");
            _pendingCapture = false;
        }

        RenderScene();
        base.Draw(gameTime);
    }

    private void RenderScene()
    {
        GraphicsDevice.Clear(new Color(12, 16, 26));

        var shake = Vector2.Zero;
        if (_shakeTimer > 0f)
        {
            shake = new Vector2(
                ((float)_rng.NextDouble() * 2f - 1f) * _shakeMag * (_shakeTimer * 4f),
                ((float)_rng.NextDouble() * 2f - 1f) * _shakeMag * (_shakeTimer * 4f));
        }

        var sel = _engine.GetUnit(_selectedUnitId);
        var moveHighlights = (sel is not null && sel.IsAlly && _selectedCardIndex < 0 && !_enemyTurnActive && _engine.Status == MatchStatus.Playing)
            ? _engine.GetReachableMoves(sel)
            : [];
        var attackHighlights = (sel is not null && sel.IsAlly && _selectedCardIndex < 0 && !_enemyTurnActive && _engine.Status == MatchStatus.Playing)
            ? _engine.GetBasicAttackTargets(sel)
            : [];
        var activeCard = (_selectedCardIndex >= 0 && _selectedCardIndex < _engine.Hand.Count) ? _engine.Hand[_selectedCardIndex] : null;
        var cardHighlights = (sel is not null && activeCard is not null && !_enemyTurnActive && _engine.Status == MatchStatus.Playing)
            ? _engine.GetCardTargets(sel, activeCard)
            : [];

        // Pass 1: Smooth-filtered scene (vignette, tiles, glow, unit portraits)
        _spriteBatch.Begin(SpriteSortMode.Deferred, BlendState.NonPremultiplied, SamplerState.LinearClamp);
        _spriteBatch.Draw(_bgVignetteTex, new Rectangle(0, TopBarH, BoardAreaW, HintBarY - TopBarH), Color.White);

        // Ambient floating motes
        foreach (var m in _motes)
        {
            _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)m.Pos.X, (int)m.Pos.Y, (int)(m.Size * 3), (int)(m.Size * 3)), m.Color);
        }

        // Board tiles
        for (var r = 0; r < _engine.Board.Rows; r++)
        {
            for (var c = 0; c < _engine.Board.Cols; c++)
            {
                DrawTile(c, r, shake, moveHighlights, attackHighlights, cardHighlights, activeCard);
            }
        }

        // Objectives glowing beacon
        foreach (var obj in _engine.Board.Objectives)
        {
            var p = CellCenter(obj.Col, obj.Row) + shake;
            var pulse = 0.65f + 0.35f * MathF.Sin(_elapsed * 3.5f);
            var glowSz = (int)(74 + pulse * 14);
            _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)p.X - glowSz / 2, (int)p.Y - glowSz / 2, glowSz, glowSz), new Color(250, 200, 60, (int)(85 * pulse)));
            if (_engine.Board.GridType == "square")
            {
                DrawRectOutline(new Rectangle((int)p.X - 31, (int)p.Y - 31, 62, 62), 3, new Color(250, 208, 70, (int)(220 * pulse)));
            }
            else
            {
                _spriteBatch.Draw(_hexBorderTex, new Rectangle((int)p.X - 37, (int)p.Y - 37, 74, 74), new Color(250, 208, 70, (int)(235 * pulse)));
            }
        }

        // Units sorted top-to-bottom for clean overlap
        foreach (var u in _engine.Units.Where(x => x.Alive).OrderBy(x => x.Row))
        {
            DrawUnit(u, shake, sel);
        }

        // Projectiles & Particles
        foreach (var pr in _projectiles)
        {
            var cur = Vector2.Lerp(pr.From, pr.To, pr.T) + shake;
            var tail = Vector2.Lerp(pr.From, pr.To, MathF.Max(0f, pr.T - 0.25f)) + shake;
            DrawLine(tail, cur, 5f, pr.Color);
            _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)cur.X - 16, (int)cur.Y - 16, 32, 32), pr.Color);
        }
        foreach (var pt in _particles)
        {
            var alpha = Math.Clamp(pt.Life / pt.MaxLife, 0f, 1f);
            var s = (int)MathF.Max(2f, pt.Size * alpha);
            _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)(pt.Pos.X + shake.X) - s, (int)(pt.Pos.Y + shake.Y) - s, s * 2, s * 2), pt.Color * alpha);
        }

        // Card artwork icons (LinearClamp so art looks sharp & painterly)
        DrawCardDockArt(sel);
        _spriteBatch.End();

        // Pass 2: Pixel-crisp UI panels, borders, HP bars, and BitmapFont text
        _spriteBatch.Begin(SpriteSortMode.Deferred, BlendState.NonPremultiplied, SamplerState.PointClamp);

        // Objective label tags on board
        foreach (var obj in _engine.Board.Objectives)
        {
            var p = CellCenter(obj.Col, obj.Row) + shake;
            var tag = _engine.Board.Id == "bridge_ambush" ? "BRIDGE" : "SEAL";
            var tw = _font.MeasureWidth(tag, 1) + 8;
            _spriteBatch.Draw(_pixel, new Rectangle((int)p.X - tw / 2, (int)p.Y - 33, tw, 12), new Color(20, 16, 8, 215));
            DrawRectOutline(new Rectangle((int)p.X - tw / 2, (int)p.Y - 33, tw, 12), 1, new Color(245, 195, 65));
            _font.DrawCentered(_spriteBatch, tag, p.X, p.Y - 30, new Color(255, 224, 105), 1, shadow: false);
        }

        // Unit HP / Shield bars & action pips
        foreach (var u in _engine.Units.Where(x => x.Alive))
        {
            DrawUnitOverlayHud(u, shake, sel);
        }

        // Hover damage preview badge over targetable enemy
        if (_hoveredCell is { } hc && sel is not null && sel.IsAlly && !_enemyTurnActive && _engine.Status == MatchStatus.Playing)
        {
            var targetUnit = _engine.GetUnitAt(hc.Col, hc.Row);
            if (targetUnit is not null && !targetUnit.IsAlly)
            {
                int? previewDmg = null;
                if (activeCard is not null && cardHighlights.Contains(hc) && activeCard.School.Equals("Pyre", StringComparison.OrdinalIgnoreCase))
                    previewDmg = _engine.EstimateAttackDamage(sel, targetUnit, activeCard.Power);
                else if (activeCard is null && attackHighlights.Contains(hc))
                    previewDmg = _engine.EstimateAttackDamage(sel, targetUnit);

                if (previewDmg.HasValue)
                {
                    var tp = CellCenter(hc.Col, hc.Row) + shake;
                    var lethal = previewDmg.Value >= targetUnit.Hp + targetUnit.Shield;
                    var txt = lethal ? $"-{previewDmg.Value} LETHAL!" : $"-{previewDmg.Value} DMG";
                    var bw = _font.MeasureWidth(txt, 1) + 12;
                    var rect = new Rectangle((int)tp.X - bw / 2, (int)tp.Y - 46, bw, 16);
                    _spriteBatch.Draw(_pixel, rect, new Color(36, 12, 16, 235));
                    DrawRectOutline(rect, 1, lethal ? new Color(255, 215, 70) : new Color(248, 81, 73));
                    _font.DrawCentered(_spriteBatch, txt, tp.X, rect.Y + 4, lethal ? new Color(255, 225, 95) : new Color(255, 130, 120), 1);
                }
            }
        }

        // Floating combat popups
        foreach (var p in _popups)
        {
            var alpha = Math.Clamp(p.Life / p.MaxLife, 0f, 1f);
            _font.DrawCentered(_spriteBatch, p.Text, p.Pos.X + shake.X, p.Pos.Y + shake.Y, p.Color * alpha, p.Scale);
        }

        // Chrome: Top Bar, Right Inspector, Contextual Hint Bar, Card Dock Text, Toast & Victory Modal
        DrawTopBar();
        DrawInspectorPanel(sel, activeCard);
        DrawHintStrip(sel, activeCard);
        DrawCardDockText(sel);

        if (_toastTimer > 0f && !string.IsNullOrEmpty(_toastText))
        {
            var alpha = Math.Clamp(_toastTimer * 1.5f, 0f, 1f);
            var tw = _font.MeasureWidth(_toastText, 1) + 24;
            var rect = new Rectangle((BoardAreaW - tw) / 2, TopBarH + 10, tw, 24);
            _spriteBatch.Draw(_pixel, rect, new Color(18, 24, 38, (int)(235 * alpha)));
            DrawRectOutline(rect, 1, new Color(240, 148, 66) * alpha);
            _font.DrawCentered(_spriteBatch, _toastText, rect.Center.X, rect.Y + 8, new Color(242, 246, 252) * alpha, 1);
        }

        if (_engine.Status != MatchStatus.Playing)
        {
            DrawEndgameModal();
        }

        _spriteBatch.End();
    }

    private void DrawTile(
        int c,
        int r,
        Vector2 shake,
        HashSet<GridPos> moveHighlights,
        HashSet<GridPos> attackHighlights,
        HashSet<GridPos> cardHighlights,
        CardDef? activeCard)
    {
        var pos = new GridPos(c, r);
        var center = CellCenter(c, r) + shake;
        var terrain = _engine.GetTerrain(c, r);
        var isSquare = _engine.Board.GridType == "square";

        var tileTint = terrain switch
        {
            "water" => new Color(46, 108, 168),
            "bridge" => new Color(196, 164, 118),
            "forest" => new Color(76, 146, 98),
            "highground" => new Color(148, 162, 188),
            "pillar" => new Color(68, 76, 98),
            "rune" => new Color(72, 186, 214),
            "hazard" => new Color(214, 86, 62),
            _ => new Color(118, 134, 162),
        };

        // Extruded 3D tabletop skirt beneath tile
        var skirtColor = new Color((int)(tileTint.R * 0.42f), (int)(tileTint.G * 0.42f), (int)(tileTint.B * 0.48f));
        var elevOffset = terrain is "highground" or "bridge" ? -4 : (terrain == "water" ? 4 : 0);

        if (isSquare)
        {
            var baseRect = new Rectangle((int)center.X - 33, (int)center.Y - 33 + elevOffset, 66, 66);
            _spriteBatch.Draw(_pixel, new Rectangle(baseRect.X, baseRect.Y + 6, baseRect.Width, baseRect.Height), skirtColor);
            _spriteBatch.Draw(_squareTopTex, baseRect, tileTint);
        }
        else
        {
            var topRect = new Rectangle((int)center.X - 38, (int)center.Y - 38 + elevOffset, 76, 76);
            _spriteBatch.Draw(_hexSkirtTex, new Rectangle(topRect.X, topRect.Y + 6, topRect.Width, topRect.Height), skirtColor);
            _spriteBatch.Draw(_hexTopTex, topRect, tileTint);
        }

        // Terrain visual tells
        var ty = center.Y + elevOffset;
        if (terrain == "water")
        {
            var wave = MathF.Sin(_elapsed * 2.2f + c * 0.8f + r * 1.1f) * 3f;
            _spriteBatch.Draw(_pixel, new Rectangle((int)(center.X - 12 + wave), (int)ty - 6, 16, 2), new Color(130, 196, 245, 130));
            _spriteBatch.Draw(_pixel, new Rectangle((int)(center.X - 4 - wave), (int)ty + 5, 14, 2), new Color(130, 196, 245, 100));
        }
        else if (terrain == "forest")
        {
            // Stylized layered pine silhouettes
            DrawPineTree(center.X - 11, ty + 4, 11);
            DrawPineTree(center.X + 9, ty + 7, 13);
            DrawPineTree(center.X, ty - 6, 10);
        }
        else if (terrain == "bridge")
        {
            _spriteBatch.Draw(_pixel, new Rectangle((int)center.X - 24, (int)ty - 14, 48, 3), new Color(224, 196, 150, 180));
            _spriteBatch.Draw(_pixel, new Rectangle((int)center.X - 24, (int)ty + 11, 48, 3), new Color(224, 196, 150, 180));
        }
        else if (terrain == "pillar")
        {
            var pr = new Rectangle((int)center.X - 15, (int)ty - 20, 30, 34);
            _spriteBatch.Draw(_pixel, new Rectangle(pr.X + 3, pr.Y + 6, pr.Width, pr.Height), new Color(12, 16, 24, 180));
            _spriteBatch.Draw(_pixel, pr, new Color(54, 62, 82));
            _spriteBatch.Draw(_pixel, new Rectangle(pr.X, pr.Y, pr.Width, 6), new Color(102, 116, 146));
            DrawRectOutline(pr, 2, new Color(34, 40, 56));
        }
        else if (terrain == "rune")
        {
            var pulse = 0.65f + 0.35f * MathF.Sin(_elapsed * 4.2f);
            _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)center.X - 26, (int)ty - 26, 52, 52), new Color(88, 226, 255, (int)(135 * pulse)));
            DrawRectOutline(new Rectangle((int)center.X - 10, (int)ty - 10, 20, 20), 2, new Color(180, 248, 255, (int)(220 * pulse)));
        }
        else if (terrain == "hazard")
        {
            var pulse = 0.65f + 0.35f * MathF.Sin(_elapsed * 5.0f + c);
            _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)center.X - 26, (int)ty - 26, 52, 52), new Color(255, 110, 40, (int)(145 * pulse)));
            for (var bar = -12; bar <= 12; bar += 8)
            {
                _spriteBatch.Draw(_pixel, new Rectangle((int)center.X - 16, (int)ty + bar, 32, 2), new Color(46, 22, 18, 210));
            }
        }

        // Tactical action highlights
        Color? overlay = null;
        Color? borderCol = null;
        if (cardHighlights.Contains(pos))
        {
            var school = activeCard?.School.ToLowerInvariant() ?? "pyre";
            overlay = school switch
            {
                "bastion" => new Color(75, 175, 255, 95),
                "gale" => new Color(75, 235, 195, 95),
                _ => new Color(255, 138, 45, 105),
            };
            borderCol = school switch
            {
                "bastion" => new Color(115, 205, 255, 240),
                "gale" => new Color(105, 250, 215, 240),
                _ => new Color(255, 175, 70, 245),
            };
        }
        else if (attackHighlights.Contains(pos))
        {
            overlay = new Color(248, 81, 73, 105);
            borderCol = new Color(255, 110, 100, 245);
        }
        else if (moveHighlights.Contains(pos))
        {
            overlay = new Color(76, 192, 235, 82);
            borderCol = new Color(102, 216, 255, 225);
        }

        if (overlay.HasValue)
        {
            if (isSquare)
            {
                var rct = new Rectangle((int)center.X - 31, (int)ty - 31, 62, 62);
                _spriteBatch.Draw(_pixel, rct, overlay.Value);
                DrawRectOutline(rct, 2, borderCol!.Value);
            }
            else
            {
                var rct = new Rectangle((int)center.X - 37, (int)ty - 37, 74, 74);
                _spriteBatch.Draw(_hexSkirtTex, rct, overlay.Value);
                _spriteBatch.Draw(_hexBorderTex, rct, borderCol!.Value);
            }
        }

        // Hover cursor highlight
        if (_hoveredCell == pos)
        {
            if (isSquare)
            {
                DrawRectOutline(new Rectangle((int)center.X - 33, (int)ty - 33, 66, 66), 2, new Color(255, 255, 255, 210));
            }
            else
            {
                _spriteBatch.Draw(_hexBorderTex, new Rectangle((int)center.X - 38, (int)ty - 38, 76, 76), new Color(255, 255, 255, 210));
            }
        }
    }

    private void DrawPineTree(float x, float y, int size)
    {
        _spriteBatch.Draw(_pixel, new Rectangle((int)x - 2, (int)y + 2, 4, 5), new Color(72, 48, 32));
        _spriteBatch.Draw(_pixel, new Rectangle((int)x - size / 2, (int)y - 2, size, 5), new Color(34, 88, 52));
        _spriteBatch.Draw(_pixel, new Rectangle((int)x - (size - 4) / 2, (int)y - 7, Math.Max(4, size - 4), 5), new Color(46, 114, 68));
        _spriteBatch.Draw(_pixel, new Rectangle((int)x - 2, (int)y - 10, 4, 4), new Color(68, 146, 90));
    }

    private void DrawUnit(UnitState u, Vector2 shake, UnitState? sel)
    {
        var basePos = (_unitVisualPos.TryGetValue(u.Id, out var vp) ? vp : CellCenter(u.Col, u.Row)) + shake;
        var terrain = _engine.GetTerrain(u.Col, u.Row);
        var elevOffset = terrain is "highground" or "bridge" ? -4f : 0f;
        var isSelected = u.Id == sel?.Id;
        var bob = MathF.Sin(_elapsed * 3.2f + u.Col * 1.3f + u.Row) * (isSelected ? 2.4f : 1.1f);
        var pos = new Vector2(basePos.X, basePos.Y + elevOffset - 3f + bob);

        // Soft contact shadow
        _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)basePos.X - 24, (int)(basePos.Y + elevOffset + 6), 48, 22), new Color(0, 0, 0, 155));

        // Selection or Faction ring glow
        var factionCol = u.IsAlly ? ParseHexColor(u.ColorHex, new Color(88, 209, 235)) : new Color(248, 81, 73);
        if (isSelected)
        {
            var pulse = 0.72f + 0.28f * MathF.Sin(_elapsed * 5f);
            _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)pos.X - 36, (int)pos.Y - 34, 72, 72), new Color(250, 198, 65, (int)(130 * pulse)));
        }
        else
        {
            _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)pos.X - 30, (int)pos.Y - 28, 60, 60), factionCol * 0.28f);
        }

        // Shield aura ring
        if (u.Shield > 0)
        {
            _spriteBatch.Draw(_circleSoftTex, new Rectangle((int)pos.X - 34, (int)pos.Y - 34, 68, 68), new Color(90, 185, 255, 110));
        }

        // Unit token artwork
        var exhausted = u.IsAlly && u.HasMoved && u.HasActed;
        var flash = _unitFlashTimer.ContainsKey(u.Id);
        var spriteTint = flash
            ? new Color(255, 150, 150)
            : (!u.IsAlly ? new Color(255, 195, 195) : (exhausted ? new Color(165, 175, 192) : Color.White));

        var size = isSelected ? 54 : 50;
        var dst = new Rectangle((int)pos.X - size / 2, (int)pos.Y - size / 2 - 2, size, size);
        if (_textures.TryGetValue(u.IconKey, out var tex))
        {
            _spriteBatch.Draw(tex, dst, spriteTint);
        }
        else
        {
            _spriteBatch.Draw(_pixel, new Rectangle(dst.X + 8, dst.Y + 8, dst.Width - 16, dst.Height - 16), factionCol);
        }
    }

    private void DrawUnitOverlayHud(UnitState u, Vector2 shake, UnitState? sel)
    {
        var basePos = (_unitVisualPos.TryGetValue(u.Id, out var vp) ? vp : CellCenter(u.Col, u.Row)) + shake;
        var terrain = _engine.GetTerrain(u.Col, u.Row);
        var elevOffset = terrain is "highground" or "bridge" ? -4f : 0f;
        var y = (int)(basePos.Y + elevOffset + 20);
        var x = (int)basePos.X - 24;

        // HP bar frame
        _spriteBatch.Draw(_pixel, new Rectangle(x - 1, y - 1, 50, 9), new Color(10, 12, 18, 235));
        var hpFrac = Math.Clamp(u.Hp / (float)Math.Max(1, u.MaxHp), 0f, 1f);
        var barCol = u.IsAlly ? new Color(72, 212, 128) : new Color(240, 82, 74);
        _spriteBatch.Draw(_pixel, new Rectangle(x, y, (int)(48 * hpFrac), 7), barCol);

        // Shield overlay strip
        if (u.Shield > 0)
        {
            var shdFrac = Math.Clamp(u.Shield / (float)Math.Max(1, u.MaxHp), 0f, 1f);
            _spriteBatch.Draw(_pixel, new Rectangle(x, y, Math.Max(4, (int)(48 * shdFrac)), 3), new Color(110, 212, 255));
        }

        // Action availability pips for allies (Move dot + Attack/Spell dot)
        if (u.IsAlly)
        {
            var pipY = y - 46;
            _spriteBatch.Draw(_pixel, new Rectangle((int)basePos.X - 9, pipY, 7, 7), !u.HasMoved ? new Color(88, 209, 235) : new Color(46, 54, 68));
            _spriteBatch.Draw(_pixel, new Rectangle((int)basePos.X + 2, pipY, 7, 7), !u.HasActed ? new Color(248, 178, 56) : new Color(46, 54, 68));
        }
        else
        {
            // Crimson hostile diamond badge above enemies
            var ex = (int)basePos.X;
            var ey = y - 46;
            _spriteBatch.Draw(_pixel, new Rectangle(ex - 4, ey, 8, 8), new Color(248, 81, 73));
            DrawRectOutline(new Rectangle(ex - 4, ey, 8, 8), 1, new Color(40, 10, 12));
        }

        // HP numeric text
        var hpText = u.Shield > 0 ? $"{u.Hp}+{u.Shield}" : $"{u.Hp}";
        _font.DrawCentered(_spriteBatch, hpText, basePos.X, y - 1, Color.White, 1);

        if (u.Id == sel?.Id)
        {
            var tag = u.Name.Split(' ')[0].ToUpperInvariant();
            _font.DrawCentered(_spriteBatch, tag, basePos.X, y + 10, new Color(255, 218, 110), 1);
        }
    }

    private void DrawTopBar()
    {
        _spriteBatch.Draw(_pixel, new Rectangle(0, 0, ScreenW, TopBarH), new Color(16, 22, 34, 248));
        _spriteBatch.Draw(_pixel, new Rectangle(0, TopBarH - 1, ScreenW, 1), new Color(52, 66, 94));

        // Left: Title + Turn
        _font.Draw(_spriteBatch, "HEXBOUND", new Vector2(16, 10), new Color(245, 190, 72), 2);
        _font.Draw(_spriteBatch, _engine.Board.Name, new Vector2(16, 32), new Color(160, 178, 208), 1);

        // Turn pill
        var turnRect = new Rectangle(246, 10, 104, 34);
        _spriteBatch.Draw(_pixel, turnRect, new Color(24, 32, 48));
        DrawRectOutline(turnRect, 1, new Color(64, 80, 112));
        _font.DrawCentered(_spriteBatch, $"TURN {_engine.TurnNumber}/{_engine.Rules.TurnLimit}", turnRect.Center.X, 16, new Color(235, 242, 252), 1);
        var phaseStr = _enemyTurnActive ? "ENEMY" : "YOUR TURN";
        var phaseCol = _enemyTurnActive ? new Color(248, 102, 94) : new Color(88, 220, 140);
        _font.DrawCentered(_spriteBatch, phaseStr, turnRect.Center.X, 29, phaseCol, 1);

        // Energy crystals pill
        var enRect = new Rectangle(360, 10, 146, 34);
        _spriteBatch.Draw(_pixel, enRect, new Color(20, 32, 46));
        DrawRectOutline(enRect, 1, new Color(66, 145, 185));
        _font.Draw(_spriteBatch, $"ENERGY {_engine.Energy}/{_engine.MaxEnergy}", new Vector2(enRect.X + 10, 14), new Color(110, 225, 255), 1);
        for (var i = 0; i < Math.Max(_engine.MaxEnergy, _engine.Energy); i++)
        {
            var filled = i < _engine.Energy;
            var orb = new Rectangle(enRect.X + 10 + i * 20, 28, 14, 10);
            _spriteBatch.Draw(_pixel, orb, filled ? new Color(88, 215, 245) : new Color(36, 48, 66));
            DrawRectOutline(orb, 1, filled ? new Color(185, 245, 255) : new Color(60, 74, 96));
        }

        // Objective tracker
        var objRect = new Rectangle(516, 10, 378, 34);
        _spriteBatch.Draw(_pixel, objRect, new Color(30, 28, 22));
        DrawRectOutline(objRect, 1, new Color(175, 138, 52));
        _font.Draw(_spriteBatch, _engine.GetObjectiveBannerText(), new Vector2(objRect.X + 10, 23), new Color(252, 224, 132), 1);

        // Switch Board button
        var swRect = GetSwitchBoardBtnRect();
        _spriteBatch.Draw(_pixel, swRect, new Color(28, 36, 54));
        DrawRectOutline(swRect, 1, new Color(76, 94, 130));
        _font.DrawCentered(_spriteBatch, "[TAB] BOARD", swRect.Center.X, 23, new Color(210, 224, 245), 1);

        // End Turn button
        var endRect = GetEndTurnBtnRect();
        var canEnd = !_enemyTurnActive && _engine.Status == MatchStatus.Playing;
        _spriteBatch.Draw(_pixel, endRect, canEnd ? new Color(196, 104, 34) : new Color(46, 52, 64));
        DrawRectOutline(endRect, 1, canEnd ? new Color(255, 190, 96) : new Color(72, 82, 98));
        _font.DrawCentered(_spriteBatch, "[SPACE] END", endRect.Center.X, 23, canEnd ? Color.White : new Color(140, 150, 165), 1);
    }

    private void DrawInspectorPanel(UnitState? sel, CardDef? activeCard)
    {
        var panel = new Rectangle(BoardAreaW, TopBarH, ScreenW - BoardAreaW, ScreenH - TopBarH);
        _spriteBatch.Draw(_pixel, panel, new Color(17, 22, 34));
        _spriteBatch.Draw(_pixel, new Rectangle(panel.X, panel.Y, 1, panel.Height), new Color(52, 66, 94));

        var x = panel.X + 16;
        var y = panel.Y + 14;
        var innerW = panel.Width - 32;

        // Inspect hovered unit first, else selected unit
        var hoveredUnit = _hoveredCell is { } hc ? _engine.GetUnitAt(hc.Col, hc.Row) : null;
        var unit = hoveredUnit ?? sel;

        _font.Draw(_spriteBatch, "TACTICAL INSPECTOR", new Vector2(x, y), new Color(142, 162, 194), 1);
        y += 18;

        if (unit is not null)
        {
            var cardRect = new Rectangle(x, y, innerW, 186);
            _spriteBatch.Draw(_pixel, cardRect, new Color(24, 32, 48));
            DrawRectOutline(cardRect, 1, unit.IsAlly ? new Color(78, 172, 205) : new Color(215, 78, 74));

            var factionLabel = unit.IsAlly ? $"ALLY . {unit.Role.ToUpperInvariant()}" : $"ENEMY . {unit.Role.ToUpperInvariant()}";
            _font.Draw(_spriteBatch, factionLabel, new Vector2(x + 12, y + 10), unit.IsAlly ? new Color(96, 214, 240) : new Color(250, 108, 100), 1);
            _font.Draw(_spriteBatch, unit.Name, new Vector2(x + 12, y + 26), Color.White, 2);

            // HP bar inside inspector
            var hpBar = new Rectangle(x + 12, y + 52, innerW - 24, 14);
            _spriteBatch.Draw(_pixel, hpBar, new Color(12, 16, 24));
            var frac = Math.Clamp(unit.Hp / (float)Math.Max(1, unit.MaxHp), 0f, 1f);
            _spriteBatch.Draw(_pixel, new Rectangle(hpBar.X + 1, hpBar.Y + 1, (int)((hpBar.Width - 2) * frac), hpBar.Height - 2),
                unit.IsAlly ? new Color(68, 204, 122) : new Color(236, 82, 74));
            var hpLine = unit.Shield > 0 ? $"HP {unit.Hp}/{unit.MaxHp} (+{unit.Shield} SHD)" : $"HP {unit.Hp}/{unit.MaxHp}";
            _font.DrawCentered(_spriteBatch, hpLine, hpBar.Center.X, hpBar.Y + 3, Color.White, 1);

            // Stat grid
            var sy = y + 78;
            DrawStatChip(x + 12, sy, 128, "ATTACK", $"{unit.Attack}", new Color(255, 165, 86));
            DrawStatChip(x + 150, sy, 128, "ARMOR", $"{unit.Armor}", new Color(130, 188, 250));
            DrawStatChip(x + 12, sy + 36, 128, "MOVE", $"{unit.MoveRange} {(unit.MoveRange == 1 ? "tile" : "tiles")}", new Color(96, 220, 236));
            DrawStatChip(x + 150, sy + 36, 128, "RANGE", $"{unit.AttackRange} {(unit.AttackRange == 1 ? "tile" : "tiles")}", new Color(195, 148, 250));

            // Turn status
            var actText = !unit.IsAlly
                ? "Acts automatically on Enemy Turn"
                : $"Move: {(unit.HasMoved ? "DONE" : "READY")}   Action: {(unit.HasActed ? "DONE" : "READY")}";
            _font.Draw(_spriteBatch, actText, new Vector2(x + 12, y + 158),
                unit.IsAlly && (!unit.HasMoved || !unit.HasActed) ? new Color(155, 235, 175) : new Color(150, 162, 182), 1);

            y += 200;
        }

        // Hovered Tile Terrain Card
        var inspectPos = _hoveredCell ?? (sel is not null ? new GridPos(sel.Col, sel.Row) : new GridPos(0, 0));
        var terrainRect = new Rectangle(x, y, innerW, 88);
        _spriteBatch.Draw(_pixel, terrainRect, new Color(22, 29, 44));
        DrawRectOutline(terrainRect, 1, new Color(56, 70, 98));
        _font.Draw(_spriteBatch, $"TILE ({inspectPos.Col},{inspectPos.Row})", new Vector2(x + 12, y + 10), new Color(138, 156, 186), 1);
        _font.Draw(_spriteBatch, _engine.GetTerrainLabel(inspectPos.Col, inspectPos.Row), new Vector2(x + 12, y + 26), new Color(246, 206, 108), 1);
        _font.DrawWrapped(_spriteBatch, _engine.GetTerrainEffectText(inspectPos.Col, inspectPos.Row), new Vector2(x + 12, y + 44), innerW - 24, new Color(198, 210, 228), 1);
        y += 102;

        // Active / Hovered Card Preview
        var previewCard = activeCard ?? (_hoveredCardIndex >= 0 && _hoveredCardIndex < _engine.Hand.Count ? _engine.Hand[_hoveredCardIndex] : null);
        var cardInfoRect = new Rectangle(x, y, innerW, 114);
        _spriteBatch.Draw(_pixel, cardInfoRect, new Color(24, 30, 44));
        DrawRectOutline(cardInfoRect, 1, previewCard is not null ? GetSchoolColor(previewCard.School) : new Color(50, 62, 86));
        if (previewCard is not null)
        {
            _font.Draw(_spriteBatch, $"{previewCard.School.ToUpperInvariant()} SPELL . COST {previewCard.Cost}", new Vector2(x + 12, y + 10), GetSchoolColor(previewCard.School), 1);
            _font.Draw(_spriteBatch, previewCard.Name, new Vector2(x + 12, y + 26), Color.White, 2);
            _font.DrawWrapped(_spriteBatch, TacticsEngine.DescribeCardLong(previewCard), new Vector2(x + 12, y + 52), innerW - 24, new Color(206, 218, 236), 1);
        }
        else
        {
            _font.Draw(_spriteBatch, "HOW TO PLAY", new Vector2(x + 12, y + 10), new Color(245, 192, 76), 1);
            _font.DrawWrapped(_spriteBatch, "1. Click an Ally (blue ring) to see BLUE move tiles and RED attack targets.", new Vector2(x + 12, y + 28), innerW - 24, new Color(194, 208, 228), 1);
            _font.DrawWrapped(_spriteBatch, "2. Click a Spell Card below (or 1-4) to spend Energy and cast.", new Vector2(x + 12, y + 66), innerW - 24, new Color(194, 208, 228), 1);
        }
        y += 128;

        // Compact Controls Legend at bottom-right
        var ctrlRect = new Rectangle(x, y, innerW, ScreenH - y - 16);
        _spriteBatch.Draw(_pixel, ctrlRect, new Color(14, 19, 30));
        DrawRectOutline(ctrlRect, 1, new Color(44, 56, 78));
        _font.Draw(_spriteBatch, "CONTROLS", new Vector2(x + 12, y + 10), new Color(138, 156, 186), 1);
        string[] lines =
        [
            "Left Click  : Select / Move / Strike",
            "Right Click : Cancel Spell",
            "Keys 1 - 4  : Toggle Spell Card",
            "Space       : End Turn (Enemy AI)",
            "Tab / R     : Switch Board / Reset",
            "Backslash   : Save Playtest Capture",
        ];
        var ly = y + 28;
        foreach (var ln in lines)
        {
            if (ly + 12 > ctrlRect.Bottom - 6) break;
            _font.Draw(_spriteBatch, ln, new Vector2(x + 12, ly), new Color(172, 186, 210), 1);
            ly += 15;
        }
    }

    private void DrawStatChip(int x, int y, int w, string label, string val, Color valColor)
    {
        var r = new Rectangle(x, y, w, 28);
        _spriteBatch.Draw(_pixel, r, new Color(16, 22, 34));
        DrawRectOutline(r, 1, new Color(44, 56, 78));
        _font.Draw(_spriteBatch, label, new Vector2(x + 8, y + 4), new Color(132, 148, 174), 1);
        _font.Draw(_spriteBatch, val, new Vector2(x + 8, y + 15), valColor, 1);
    }

    private void DrawHintStrip(UnitState? sel, CardDef? activeCard)
    {
        var strip = new Rectangle(0, HintBarY, BoardAreaW, HintBarH);
        _spriteBatch.Draw(_pixel, strip, new Color(20, 26, 40));
        _spriteBatch.Draw(_pixel, new Rectangle(0, HintBarY, BoardAreaW, 1), new Color(52, 66, 94));

        string hint;
        Color col;
        if (_enemyTurnActive)
        {
            hint = "ENEMY TURN - Ironveil forces are advancing...";
            col = new Color(252, 125, 115);
        }
        else if (activeCard is not null && sel is not null)
        {
            hint = $"CASTING {activeCard.Name.ToUpperInvariant()} ({activeCard.Cost} Energy) from {sel.Name} - Click a highlighted target or Right-Click to cancel";
            col = GetSchoolColor(activeCard.School);
        }
        else if (sel is not null && sel.IsAlly)
        {
            if (sel.HasMoved && sel.HasActed)
                hint = $"{sel.Name} finished acting - Click another Ally with ready pips, or press [SPACE] to End Turn";
            else
                hint = $"{sel.Name} selected - Click BLUE tile to move, RED enemy to strike, or pick a Card [1-4]";
            col = new Color(216, 228, 246);
        }
        else
        {
            hint = "Click any Sunward Ally unit to begin your turn";
            col = new Color(216, 228, 246);
        }

        _font.DrawCentered(_spriteBatch, hint, BoardAreaW * 0.5f, HintBarY + 10, col, 1);
    }

    private void DrawCardDockArt(UnitState? sel)
    {
        _spriteBatch.Draw(_pixel, new Rectangle(0, DockY, BoardAreaW, DockH), new Color(14, 19, 30));

        for (var i = 0; i < _engine.Hand.Count; i++)
        {
            var card = _engine.Hand[i];
            var rect = GetCardRect(i, hovered: i == _hoveredCardIndex);
            var affordable = _engine.Energy >= card.Cost && sel is not null && sel.IsAlly && !sel.HasActed && !_enemyTurnActive;
            var selected = i == _selectedCardIndex;
            var schoolCol = GetSchoolColor(card.School);

            // Card drop shadow
            _spriteBatch.Draw(_pixel, new Rectangle(rect.X + 4, rect.Y + 6, rect.Width, rect.Height), new Color(4, 6, 12, 180));
            // Outer glow if selected
            if (selected)
            {
                _spriteBatch.Draw(_pixel, new Rectangle(rect.X - 3, rect.Y - 3, rect.Width + 6, rect.Height + 6), new Color(255, 206, 78));
            }
            // Body
            _spriteBatch.Draw(_pixel, rect, affordable ? new Color(26, 34, 50) : new Color(20, 24, 34));
            // School top ribbon
            _spriteBatch.Draw(_pixel, new Rectangle(rect.X, rect.Y, rect.Width, 24), schoolCol * (affordable ? 0.35f : 0.14f));

            // Art box on left side of card
            var artRect = new Rectangle(rect.X + 10, rect.Y + 32, 66, 66);
            if (card.Icon is not null && _textures.TryGetValue(card.Icon, out var ctex))
            {
                _spriteBatch.Draw(ctex, artRect, affordable ? Color.White : new Color(110, 118, 134));
            }
        }
    }

    private void DrawCardDockText(UnitState? sel)
    {
        _spriteBatch.Draw(_pixel, new Rectangle(0, DockY, BoardAreaW, 1), new Color(56, 70, 98));

        for (var i = 0; i < _engine.Hand.Count; i++)
        {
            var card = _engine.Hand[i];
            var rect = GetCardRect(i, hovered: i == _hoveredCardIndex);
            var affordable = _engine.Energy >= card.Cost && sel is not null && sel.IsAlly && !sel.HasActed && !_enemyTurnActive;
            var selected = i == _selectedCardIndex;
            var schoolCol = GetSchoolColor(card.School);

            DrawRectOutline(rect, selected ? 2 : 1, selected ? new Color(255, 215, 86) : (affordable ? schoolCol * 0.85f : new Color(48, 56, 72)));
            DrawRectOutline(new Rectangle(rect.X + 10, rect.Y + 32, 66, 66), 1, affordable ? schoolCol * 0.65f : new Color(44, 52, 66));

            // Cost badge top-left
            var gem = new Rectangle(rect.X + 6, rect.Y + 4, 20, 16);
            _spriteBatch.Draw(_pixel, gem, affordable ? new Color(40, 140, 195) : new Color(46, 52, 64));
            DrawRectOutline(gem, 1, affordable ? new Color(155, 235, 255) : new Color(75, 82, 96));
            _font.DrawCentered(_spriteBatch, $"{card.Cost}", gem.Center.X, gem.Y + 4, Color.White, 1);

            // Hotkey badge top-right
            _font.DrawRight(_spriteBatch, $"[{i + 1}]", rect.Right - 8, rect.Y + 8, new Color(165, 182, 208), 1);

            // School tag
            _font.Draw(_spriteBatch, card.School.ToUpperInvariant(), new Vector2(rect.X + 32, rect.Y + 8), affordable ? schoolCol : new Color(110, 120, 138), 1);

            // Card Name + Effect Summary on right of art
            var tx = rect.X + 84;
            _font.DrawWrapped(_spriteBatch, card.Name, new Vector2(tx, rect.Y + 34), rect.Width - 92, affordable ? Color.White : new Color(128, 136, 152), 1);
            _font.DrawWrapped(_spriteBatch, TacticsEngine.DescribeCardShort(card), new Vector2(tx, rect.Y + 64), rect.Width - 92, affordable ? new Color(246, 208, 112) : new Color(108, 116, 130), 1);

            var footer = selected ? "CLICK TARGET" : (affordable ? "READY" : (_engine.Energy < card.Cost ? "LOW ENERGY" : "ACTED"));
            var footCol = selected ? new Color(255, 224, 96) : (affordable ? new Color(120, 220, 165) : new Color(120, 128, 144));
            _font.Draw(_spriteBatch, footer, new Vector2(rect.X + 10, rect.Bottom - 16), footCol, 1);
        }
    }

    private void DrawEndgameModal()
    {
        _spriteBatch.Draw(_pixel, new Rectangle(0, 0, ScreenW, ScreenH), new Color(6, 9, 16, 185));
        var box = new Rectangle(ScreenW / 2 - 220, ScreenH / 2 - 108, 440, 216);
        var win = _engine.Status == MatchStatus.Victory;
        var accent = win ? new Color(246, 196, 68) : new Color(242, 86, 80);

        _spriteBatch.Draw(_pixel, box, new Color(20, 26, 40));
        DrawRectOutline(box, 2, accent);

        _font.DrawCentered(_spriteBatch, win ? "VICTORY!" : "DEFEAT", box.Center.X, box.Y + 24, accent, 3);
        _font.DrawCentered(_spriteBatch, _engine.StatusSummary, box.Center.X, box.Y + 68, new Color(224, 234, 248), 1);
        _font.DrawCentered(_spriteBatch, $"Turns Taken: {_engine.TurnNumber}   .   Enemies Defeated: {_engine.EnemiesDefeated}", box.Center.X, box.Y + 96, new Color(156, 174, 202), 1);

        var replayBtn = GetModalReplayRect();
        _spriteBatch.Draw(_pixel, replayBtn, new Color(34, 48, 72));
        DrawRectOutline(replayBtn, 1, new Color(104, 142, 196));
        _font.DrawCentered(_spriteBatch, "[R] PLAY AGAIN", replayBtn.Center.X, replayBtn.Y + 14, Color.White, 1);

        var nextBtn = GetModalNextBoardRect();
        _spriteBatch.Draw(_pixel, nextBtn, new Color(196, 108, 36));
        DrawRectOutline(nextBtn, 1, new Color(255, 196, 104));
        _font.DrawCentered(_spriteBatch, "[TAB] NEXT BOARD", nextBtn.Center.X, nextBtn.Y + 14, Color.White, 1);
    }

    private static Color GetSchoolColor(string school) => school.ToLowerInvariant() switch
    {
        "pyre" => new Color(250, 134, 54),
        "bastion" => new Color(96, 184, 252),
        "gale" => new Color(82, 230, 198),
        _ => new Color(180, 192, 214),
    };

    private void DrawRectOutline(Rectangle rect, int thickness, Color color)
    {
        _spriteBatch.Draw(_pixel, new Rectangle(rect.X, rect.Y, rect.Width, thickness), color);
        _spriteBatch.Draw(_pixel, new Rectangle(rect.X, rect.Bottom - thickness, rect.Width, thickness), color);
        _spriteBatch.Draw(_pixel, new Rectangle(rect.X, rect.Y, thickness, rect.Height), color);
        _spriteBatch.Draw(_pixel, new Rectangle(rect.Right - thickness, rect.Y, thickness, rect.Height), color);
    }

    private void DrawLine(Vector2 a, Vector2 b, float thickness, Color color)
    {
        var diff = b - a;
        var len = diff.Length();
        if (len < 0.5f) return;
        var angle = MathF.Atan2(diff.Y, diff.X);
        _spriteBatch.Draw(_pixel, a, null, color, angle, new Vector2(0f, 0.5f), new Vector2(len, thickness), SpriteEffects.None, 0f);
    }

    private static Color ParseHexColor(string? hex, Color fallback)
    {
        if (string.IsNullOrWhiteSpace(hex)) return fallback;
        var clean = hex.TrimStart('#');
        if (clean.Length != 6) return fallback;
        try
        {
            return new Color(
                Convert.ToByte(clean[..2], 16),
                Convert.ToByte(clean[2..4], 16),
                Convert.ToByte(clean[4..6], 16));
        }
        catch { return fallback; }
    }

    private static bool InsidePointyHex(float nx, float ny, float radiusScale = 1f)
    {
        var dx = MathF.Abs(nx) / radiusScale;
        var dy = MathF.Abs(ny) / radiusScale;
        return dx <= 0.866f && (0.5f * dx + 0.866f * dy) <= 0.866f;
    }

    private static Texture2D BuildTexturedHexTile(GraphicsDevice device, int size, Texture2D? stoneTex)
    {
        var tex = new Texture2D(device, size, size);
        var data = new Color[size * size];
        Color[]? stonePixels = null;
        int sw = 0, sh = 0;
        if (stoneTex is not null)
        {
            sw = stoneTex.Width;
            sh = stoneTex.Height;
            stonePixels = new Color[sw * sh];
            stoneTex.GetData(stonePixels);
        }

        var half = size * 0.5f;
        var r = half - 2f;
        for (var y = 0; y < size; y++)
        {
            for (var x = 0; x < size; x++)
            {
                var nx = (x - half) / r;
                var ny = (y - half) / r;
                if (!InsidePointyHex(nx, ny, 1.0f))
                {
                    data[y * size + x] = Color.Transparent;
                    continue;
                }

                // Sample stone texture luminance so tint color modulates cleanly
                var lum = 0.86f;
                if (stonePixels is not null)
                {
                    var sc = stonePixels[(y % sh) * sw + (x % sw)];
                    var rawLum = (sc.R * 0.30f + sc.G * 0.59f + sc.B * 0.11f) / 255f;
                    lum = 0.62f + rawLum * 0.58f;
                }

                // 3D beveled rim shading: top-left highlight, bottom-right recessed rim
                var onRim = !InsidePointyHex(nx, ny, 0.88f);
                if (onRim)
                {
                    var lightBias = (-nx * 0.5f - ny * 0.85f);
                    lum *= lightBias > 0 ? 1.24f : 0.72f;
                }
                else
                {
                    lum *= 1.0f - (ny * 0.08f);
                }

                var v = (byte)Math.Clamp((int)(lum * 255f), 0, 255);
                data[y * size + x] = new Color(v, v, v, (byte)255);
            }
        }
        tex.SetData(data);
        return tex;
    }

    private static Texture2D BuildTexturedSquareTile(GraphicsDevice device, int size, Texture2D? stoneTex)
    {
        var tex = new Texture2D(device, size, size);
        var data = new Color[size * size];
        Color[]? stonePixels = null;
        int sw = 0, sh = 0;
        if (stoneTex is not null)
        {
            sw = stoneTex.Width;
            sh = stoneTex.Height;
            stonePixels = new Color[sw * sh];
            stoneTex.GetData(stonePixels);
        }

        for (var y = 0; y < size; y++)
        {
            for (var x = 0; x < size; x++)
            {
                var lum = 0.86f;
                if (stonePixels is not null)
                {
                    var sc = stonePixels[(y % sh) * sw + (x % sw)];
                    var rawLum = (sc.R * 0.30f + sc.G * 0.59f + sc.B * 0.11f) / 255f;
                    lum = 0.62f + rawLum * 0.58f;
                }
                if (x < 3 || y < 3) lum *= 1.22f;
                else if (x >= size - 3 || y >= size - 3) lum *= 0.72f;

                var v = (byte)Math.Clamp((int)(lum * 255f), 0, 255);
                data[y * size + x] = new Color(v, v, v, (byte)255);
            }
        }
        tex.SetData(data);
        return tex;
    }

    private static Texture2D BuildPointyHexMask(GraphicsDevice device, int size, bool solidFill, bool borderOnly)
    {
        var tex = new Texture2D(device, size, size);
        var data = new Color[size * size];
        var half = size * 0.5f;
        var r = half - 2f;
        for (var y = 0; y < size; y++)
        {
            for (var x = 0; x < size; x++)
            {
                var nx = (x - half) / r;
                var ny = (y - half) / r;
                var outer = InsidePointyHex(nx, ny, 1.0f);
                var inner = InsidePointyHex(nx, ny, 0.88f);
                var draw = borderOnly ? (outer && !inner) : (solidFill && outer);
                data[y * size + x] = draw ? Color.White : Color.Transparent;
            }
        }
        tex.SetData(data);
        return tex;
    }

    private static Texture2D BuildRadialGlowTexture(GraphicsDevice device, int size)
    {
        var tex = new Texture2D(device, size, size);
        var data = new Color[size * size];
        var half = size * 0.5f;
        for (var y = 0; y < size; y++)
        {
            for (var x = 0; x < size; x++)
            {
                var dx = (x + 0.5f - half) / half;
                var dy = (y + 0.5f - half) / half;
                var dist = MathF.Sqrt(dx * dx + dy * dy);
                var a = MathF.Max(0f, 1f - dist);
                a = a * a;
                data[y * size + x] = new Color(255, 255, 255, (int)(a * 255f));
            }
        }
        tex.SetData(data);
        return tex;
    }

    private static Texture2D BuildVignetteTexture(GraphicsDevice device, int w, int h)
    {
        var tex = new Texture2D(device, w, h);
        var data = new Color[w * h];
        for (var y = 0; y < h; y++)
        {
            for (var x = 0; x < w; x++)
            {
                var dx = (x / (float)w - 0.5f) * 2f;
                var dy = (y / (float)h - 0.5f) * 2f;
                var d = MathF.Min(1f, MathF.Sqrt(dx * dx + dy * dy));
                var r = (int)MathHelper.Lerp(26, 10, d);
                var g = (int)MathHelper.Lerp(34, 13, d);
                var b = (int)MathHelper.Lerp(54, 22, d);
                data[y * w + x] = new Color(r, g, b, 255);
            }
        }
        tex.SetData(data);
        return tex;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _bridge.Dispose();
            _font?.Dispose();
        }
        base.Dispose(disposing);
    }
}
