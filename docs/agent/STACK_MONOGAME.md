# Flagship Stack Blueprint — C# + MonoGame

**C# + MonoGame** is Mise Maker's mature native 2D/3D flagship stack: rock-solid cross-platform desktop rendering (`MonoGame.Framework.DesktopGL`), fast incremental `dotnet` builds and tests, direct disk captures into `docs/captures/`, and built-in `HttpClient` support for live **World & Scene** SSE sync.

*(Organize internal C# game code however fits the project best—this guide covers only the thin boundary with Mise Maker.)*

---

## 1. Recommended Project Layout

```
<game-dir>/
├── MyGame.csproj           # MonoGame.Framework.DesktopGL (net8.0 or net9.0)
├── Program.cs
├── studio.config.json      # commands.play = ["dotnet", "run"], commands.linter = ["dotnet", "test"]
├── pipeline.config.json
├── AGENTS.md / CLAUDE.md
├── assets/                 # Raw textures (.png), audio (.wav/.ogg), 3D models (.glb)
├── data/                   # Declarative JSON tuning & scenes edited live in Studio
├── docs/
│   ├── GAME_DESIGN.md
│   ├── captures/           # Native PNG + .meta.json playtest screenshots
│   └── review_ledger.json
├── .mise-maker/
│   └── tabs/               # Game-specific custom Mise Maker tabs (*.tsx)
├── src/                    # Game source + MiseBridge.cs
└── tests/                  # Optional headless test project run via `dotnet test`
```

### Keeping `assets/` & `data/` Directly Editable (Skip MGCB `.xnb` for Iteration)
Mise Maker edits and reviews raw files directly inside `assets/` and `data/`. To keep live iteration friction-free without rebuilding MGCB (`.xnb`) content bundles on every tweak:
- Load textures directly via `Texture2D.FromStream(GraphicsDevice, stream)` (from `assets/.../*.png`).
- Load audio directly via `SoundEffect.FromStream(stream)` (from `assets/.../*.wav`, or `NVorbis` for `.ogg`).
- Load JSON directly via `System.Text.Json.JsonSerializer` (from `data/.../*.json`).
- For 3D `.glb`/`.gltf` assets, load raw models directly (e.g. via `SharpGLTF.Core`) so files previewed in **Assets** and placed in 3D **World & Scene** match runtime 1:1.
- Ensure paths resolve relative to the repo root (or copy `assets/` and `data/` only on release publish, reading directly from the workspace directory during dev).

---

## 2. Native Playtest Capture Hotkey (`docs/captures/`)

Listen for `Keys.OemPipe` (`\` silent snap) and `Keys.F10` (pause+snap) on key-press transition:
1. Render the **full composed frame (including HUD/UI overlays by default)** to a `RenderTarget2D` (or copy the backbuffer into a `Texture2D`) and call `target.SaveAsPng(stream, target.Width, target.Height)` into `docs/captures/playtest_<timestamp>.png`.
2. Write a companion `docs/captures/playtest_<timestamp>.meta.json` containing `{ captured_at, source: "hotkey", paused_on_capture, level_id, room_id, camera: { x, y, zoom }, viewport: { width, height }, player, entities }`.
3. Mise Maker watches `docs/captures/` via `fs.watch` and pops new frames into **Captures** automatically with screen-to-world crop projection.

```csharp
using System.Text.Json;
using Microsoft.Xna.Framework.Graphics;

public static void SavePlaytestCapture(
    RenderTarget2D frame,
    string capturesDir,
    bool paused,
    object metaPayload)
{
    Directory.CreateDirectory(capturesDir);
    var stamp = DateTime.UtcNow.ToString("yyyyMMdd_HHmmss_fff");
    var pngPath = Path.Combine(capturesDir, $"playtest_{stamp}.png");
    var metaPath = Path.Combine(capturesDir, $"playtest_{stamp}.meta.json");

    using (var fs = File.Create(pngPath))
    {
        frame.SaveAsPng(fs, frame.Width, frame.Height);
    }

    var json = JsonSerializer.Serialize(metaPayload, new JsonSerializerOptions { WriteIndented = true });
    File.WriteAllText(metaPath, json);
}
```

---

## 3. Optional Live Preview Sync & Perf Telemetry

### Live **World & Scene** SSE Sync (`GET /api/scene/events`)
When dragging objects or saving scenes in Mise Maker's 2D/3D **World & Scene** editor, the sidecar broadcasts Server-Sent Events on `http://127.0.0.1:4174/api/scene/events`. In C#, a tiny background `Task` can enqueue events for the main `Update` thread:

```csharp
using System.Collections.Concurrent;
using System.Text.Json;

public sealed class MiseLiveSync : IDisposable
{
    private readonly CancellationTokenSource _cts = new();
    private readonly ConcurrentQueue<JsonDocument> _queue = new();

    public void Start(string url = "http://127.0.0.1:4174/api/scene/events")
    {
        _ = Task.Run(async () =>
        {
            using var http = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
            while (!_cts.IsCancellationRequested)
            {
                try
                {
                    using var stream = await http.GetStreamAsync(url, _cts.Token);
                    using var reader = new StreamReader(stream);
                    while (!_cts.IsCancellationRequested && await reader.ReadLineAsync(_cts.Token) is { } line)
                    {
                        if (line.StartsWith("data: ", StringComparison.Ordinal))
                        {
                            _queue.Enqueue(JsonDocument.Parse(line.AsSpan(6).ToString()));
                        }
                    }
                }
                catch
                {
                    await Task.Delay(1500, _cts.Token); // Studio offline — retry quietly
                }
            }
        });
    }

    public bool TryDequeue(out JsonDocument doc) => _queue.TryDequeue(out doc!);
    public void Dispose() => _cts.Cancel();
}
```

Drain `TryDequeue` inside `Update(GameTime)`:
- On `type == "transform"`: apply `{ entityId, position, rotation, scale, col, row, props }` to the live scene entity.
- On `type == "data_saved"`: reload the edited JSON file from `data/`.

*(You can also POST frame-time samples to `http://127.0.0.1:4174/api/perf/ingest` for live **Performance** telemetry — see `PERFORMANCE.md`.)*

---

## 4. Verification Checklist Before Human Playtest

1. Run `dotnet test` (or `dotnet build` if no test project exists yet) with zero errors.
2. Confirm `dotnet run` launches cleanly from Mise Maker's **▶ Play** button.
3. Verify pressing `\` writes a PNG + `.meta.json` into `docs/captures/` that appears immediately in the **Captures** tab.

---

## Data-Driven Parity Enforcement (`verify` / `parity-audit`)
- **Single Source of Truth for Worlds & Rules:** Author static level/board layout, placed entities, and gameplay definitions in declarative files under `data/` (for example, JSON/TOML maps, entity rosters, item/card tables, or rule sets) rather than hardcoding entity or tile instances in C# startup code, so **World & Scene** and **Tuning** stay 1:1 with the running game.
- **Discoverable Assets on Disk:** Keep all playable sprites, textures, icons, and audio files as real files under `assets/` so the **Assets** tab and your `dotnet test` suite can inspect and verify every file on disk.
- Mise Maker's `verify` and `parity-audit` actions enforce data-to-disk and code-to-disk parity automatically.


## Direct Verification Jump (`mise/jump_to` & Checkpoints)
- Advertise `"jump_to"` plus `checkpoints: [{ id, label, scene? }]` in `POST /api/game/live-state`.
- Read `MISE_VERIFY_TARGET` on startup for **Play & Jump** boot warps and report `consumed_boot_jump: true` in heartbeats.
- Handle `"mise/jump_to"` in the SSE `live_command` loop (see `examples/hexbound/src/MiseBridge.cs` & `HexboundGame.cs`).
