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

    private SpriteBatch _spriteBatch = null!;
    private RenderTarget2D _captureTarget = null!;
    private Texture2D _pixel = null!;
    private Texture2D _hexFill = null!;
    private readonly Dictionary<string, Texture2D> _textures = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, SoundEffect> _sounds = new(StringComparer.OrdinalIgnoreCase);

    private BoardDoc _board = new();
    private List<CardDef> _cards = [];
    private int _boardIndex;
    private readonly string[] _boardPaths = ["boards/bridge_ambush.json", "boards/vault_puzzle.json"];
    private string? _selectedEntityId;
    private int _selectedCardIndex;
    private bool _paused;
    private bool _pendingCapture;
    private bool _pendingCapturePaused;
    private readonly bool _captureViewsMode;
    private int _captureViewsFrames;

    private KeyboardState _prevKb;
    private MouseState _prevMouse;

    private const int ScreenW = 960;
    private const int ScreenH = 600;
    private const float HexRadius = 34f;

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
        Window.Title = "Hexbound (C# + MonoGame) — Click Unit/Cell · Tab Board · R Reload · \\ Capture";
    }

    protected override void Initialize()
    {
        base.Initialize();
        _bridge.StartLiveSync();
        Console.WriteLine("[Hexbound] Window ready (C# + MonoGame DesktopGL)");
    }

    protected override void LoadContent()
    {
        _spriteBatch = new SpriteBatch(GraphicsDevice);
        _captureTarget = new RenderTarget2D(GraphicsDevice, ScreenW, ScreenH);

        _pixel = new Texture2D(GraphicsDevice, 1, 1);
        _pixel.SetData([Color.White]);
        _hexFill = BuildPointyHexTexture(GraphicsDevice, 68);

        LoadRawAssets();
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
        _board = HexboundDataLoader.LoadBoard(_root, _boardPaths[_boardIndex]);
        _cards = HexboundDataLoader.LoadCards(_root).Cards.Take(4).ToList();
        if (_selectedEntityId is null || !_board.Entities.Any(e => e.Id == _selectedEntityId))
        {
            _selectedEntityId = _board.Entities.FirstOrDefault(e => e.Kind == "ally")?.Id;
        }
        Window.Title = $"Hexbound (C# + MonoGame) — {_board.Name} · Tab Board · R Reload · \\ Capture";
    }

    protected override void Update(GameTime gameTime)
    {
        _bridge.RecordFrameMs(gameTime.ElapsedGameTime.TotalMilliseconds, gameTime.TotalGameTime.TotalSeconds, _board.Id);

        if (_captureViewsMode)
        {
            _captureViewsFrames++;
            if (_captureViewsFrames == 4)
            {
                _pendingCapture = true;
                _pendingCapturePaused = false;
            }
            else if (_captureViewsFrames >= 8)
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
            else if (ev.Type == "transform" && !string.IsNullOrEmpty(ev.EntityId))
            {
                var ent = _board.Entities.FirstOrDefault(e => e.Id == ev.EntityId);
                if (ent is not null)
                {
                    if (ev.Col.HasValue) ent.Col = ev.Col.Value;
                    if (ev.Row.HasValue) ent.Row = ev.Row.Value;
                }
            }
        }

        var kb = Keyboard.GetState();
        var mouse = Mouse.GetState();

        if (JustPressed(kb, Keys.Escape)) Exit();
        if (JustPressed(kb, Keys.R)) ReloadData();
        if (JustPressed(kb, Keys.Tab))
        {
            _boardIndex = (_boardIndex + 1) % _boardPaths.Length;
            _selectedEntityId = null;
            ReloadData();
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

        if (!_paused && mouse.LeftButton == ButtonState.Pressed && _prevMouse.LeftButton == ButtonState.Released)
        {
            HandleClick(mouse.X, mouse.Y);
        }

        _prevKb = kb;
        _prevMouse = mouse;
        base.Update(gameTime);
    }

    private void HandleClick(int mx, int my)
    {
        // Card hand bar click
        if (my >= ScreenH - 110)
        {
            for (var i = 0; i < _cards.Count; i++)
            {
                var rect = new Rectangle(220 + i * 135, ScreenH - 102, 120, 88);
                if (rect.Contains(mx, my))
                {
                    _selectedCardIndex = i;
                    PlaySfx("audio/card_play.wav");
                    return;
                }
            }
            return;
        }

        // Grid cell click: pick unit or move selected unit
        for (var r = 0; r < _board.Rows; r++)
        {
            for (var c = 0; c < _board.Cols; c++)
            {
                var center = CellCenter(c, r);
                if (Vector2.Distance(center, new Vector2(mx, my)) <= HexRadius * 0.88f)
                {
                    var clicked = _board.Entities.FirstOrDefault(e => e.Col == c && e.Row == r);
                    if (clicked is not null)
                    {
                        _selectedEntityId = clicked.Id;
                        PlaySfx("audio/card_play.wav");
                    }
                    else if (_selectedEntityId is not null)
                    {
                        var sel = _board.Entities.FirstOrDefault(e => e.Id == _selectedEntityId);
                        if (sel is not null)
                        {
                            sel.Col = c;
                            sel.Row = r;
                            PlaySfx("audio/hex_move.wav");
                        }
                    }
                    return;
                }
            }
        }
    }

    private void PlaySfx(string key)
    {
        if (_sounds.TryGetValue(key, out var sfx)) sfx.Play(0.45f, 0f, 0f);
    }

    private bool JustPressed(KeyboardState cur, Keys key) => cur.IsKeyDown(key) && !_prevKb.IsKeyDown(key);

    private Vector2 CellCenter(int col, int row)
    {
        if (_board.GridType == "square")
        {
            const float cell = 64f;
            var startX = (ScreenW - _board.Cols * cell) * 0.5f + cell * 0.5f;
            const float startY = 72f;
            return new Vector2(startX + col * cell, startY + row * cell);
        }

        var w = MathF.Sqrt(3f) * HexRadius;
        var h = 1.5f * HexRadius;
        var offsetX = (row % 2 == 1) ? w * 0.5f : 0f;
        var originX = (ScreenW - _board.Cols * w) * 0.5f + w * 0.5f;
        const float originY = 78f;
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
                level_id = _board.Id,
                camera = new { x = ScreenW / 2, y = ScreenH / 2, zoom = 1 },
                viewport = new { width = ScreenW, height = ScreenH },
                entities = _board.Entities.Select(e =>
                {
                    var p = CellCenter(e.Col, e.Row);
                    return new { id = e.Id, kind = e.Kind, x = (int)p.X, y = (int)p.Y };
                }).ToArray(),
            };
            var fileStem = _captureViewsMode ? "hexbound_view" : null;
            var saved = MiseBridge.SavePlaytestCapture(_captureTarget, _root, _pendingCapturePaused, meta, fileStem);
            Console.WriteLine($"[Hexbound] Saved capture -> {saved}");
            _pendingCapture = false;
        }

        RenderScene();
        base.Draw(gameTime);
    }

    private void RenderScene()
    {
        GraphicsDevice.Clear(new Color(14, 18, 28));
        _spriteBatch.Begin(SpriteSortMode.Deferred, BlendState.AlphaBlend, SamplerState.PointClamp);

        var tileLookup = new Dictionary<(int, int), BoardTileDef>();
        foreach (var t in _board.Tiles)
        {
            tileLookup[(t.Col, t.Row)] = t;
        }
        for (var r = 0; r < _board.Rows; r++)
        {
            for (var c = 0; c < _board.Cols; c++)
            {
                var center = CellCenter(c, r);
                var fill = new Color(34, 42, 58);
                if (tileLookup.TryGetValue((c, r), out var special))
                {
                    fill = ParseHexColor(special.Color, new Color(75, 92, 120));
                }

                if (_board.GridType == "square")
                {
                    _spriteBatch.Draw(_pixel, new Rectangle((int)center.X - 28, (int)center.Y - 28, 56, 56), fill);
                }
                else
                {
                    _spriteBatch.Draw(_hexFill, new Rectangle((int)center.X - 31, (int)center.Y - 31, 62, 62), fill);
                }
            }
        }

        // Objectives ring
        foreach (var obj in _board.Objectives)
        {
            var p = CellCenter(obj.Col, obj.Row);
            _spriteBatch.Draw(_pixel, new Rectangle((int)p.X - 18, (int)p.Y - 18, 36, 4), new Color(240, 180, 41));
            _spriteBatch.Draw(_pixel, new Rectangle((int)p.X - 18, (int)p.Y + 14, 36, 4), new Color(240, 180, 41));
        }

        // Units
        foreach (var ent in _board.Entities)
        {
            var p = CellCenter(ent.Col, ent.Row);
            var tint = ParseHexColor(ent.Color, ent.Kind == "ally" ? new Color(88, 209, 235) : new Color(248, 81, 73));
            if (ent.Id == _selectedEntityId)
            {
                _spriteBatch.Draw(_pixel, new Rectangle((int)p.X - 24, (int)p.Y - 24, 48, 48), new Color(240, 136, 62, 140));
            }

            var texKey = ent.Id.Contains("arcanist") ? "units/arcanist.png"
                : ent.Id.Contains("skirmisher") ? "units/skirmisher.png"
                : "units/vanguard.png";
            if (_textures.TryGetValue(texKey, out var tex))
            {
                _spriteBatch.Draw(tex, new Rectangle((int)p.X - 20, (int)p.Y - 20, 40, 40), Color.White);
            }
            else
            {
                _spriteBatch.Draw(_pixel, new Rectangle((int)p.X - 16, (int)p.Y - 16, 32, 32), tint);
            }
            // Team bar
            _spriteBatch.Draw(_pixel, new Rectangle((int)p.X - 18, (int)p.Y + 20, 36, 4), tint);
        }

        // Bottom hand dock
        _spriteBatch.Draw(_pixel, new Rectangle(0, ScreenH - 112, ScreenW, 112), new Color(18, 24, 36));
        for (var i = 0; i < _cards.Count; i++)
        {
            var card = _cards[i];
            var rect = new Rectangle(220 + i * 135, ScreenH - 102, 120, 88);
            var border = i == _selectedCardIndex ? new Color(240, 136, 62) : new Color(54, 66, 92);
            _spriteBatch.Draw(_pixel, new Rectangle(rect.X - 2, rect.Y - 2, rect.Width + 4, rect.Height + 4), border);
            _spriteBatch.Draw(_pixel, rect, new Color(28, 36, 52));
            if (card.Icon is not null && _textures.TryGetValue(card.Icon, out var ctex))
            {
                _spriteBatch.Draw(ctex, new Rectangle(rect.X + 28, rect.Y + 12, 64, 64), Color.White);
            }
        }

        _spriteBatch.End();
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
        catch
        {
            return fallback;
        }
    }

    private static Texture2D BuildPointyHexTexture(GraphicsDevice device, int size)
    {
        var tex = new Texture2D(device, size, size);
        var data = new Color[size * size];
        var half = size * 0.5f;
        var r = half - 2f;
        for (var y = 0; y < size; y++)
        {
            for (var x = 0; x < size; x++)
            {
                var dx = MathF.Abs(x - half) / r;
                var dy = MathF.Abs(y - half) / r;
                var inside = dx <= 0.866f && (0.5f * dx + 0.866f * dy) <= 0.866f;
                data[y * size + x] = inside ? Color.White : Color.Transparent;
            }
        }
        tex.SetData(data);
        return tex;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _bridge.Dispose();
        base.Dispose(disposing);
    }
}
