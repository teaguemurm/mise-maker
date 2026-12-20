using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using Microsoft.Xna.Framework.Graphics;

namespace Hexbound;

public sealed record MiseSceneEvent(
    string Type,
    string? EntityId,
    int? Col,
    int? Row,
    string? File,
    string? Method = null,
    bool? Paused = null,
    bool? ShowGizmos = null,
    bool? GodMode = null,
    int? Frames = null);

public sealed class MiseBridge : IDisposable
{
    private readonly string _apiBase;
    private readonly CancellationTokenSource _cts = new();
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(1.5) };
    private readonly ConcurrentQueue<MiseSceneEvent> _events = new();
    private readonly List<double> _frameSamples = [];
    private double _lastPerfPushSec;
    private double _lastStatePushSec = -10.0;

    public bool Connected { get; private set; }

    public MiseBridge(string apiBase = "http://127.0.0.1:4174")
    {
        _apiBase = apiBase.TrimEnd('/');
    }

    public void StartLiveSync()
    {
        _ = Task.Run(async () =>
        {
            using var http = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
            while (!_cts.IsCancellationRequested)
            {
                try
                {
                    using var stream = await http.GetStreamAsync($"{_apiBase}/api/scene/events", _cts.Token);
                    Connected = true;
                    using var reader = new StreamReader(stream);
                    while (!_cts.IsCancellationRequested && await reader.ReadLineAsync(_cts.Token) is { } line)
                    {
                        if (!line.StartsWith("data: ", StringComparison.Ordinal)) continue;
                        try
                        {
                            using var doc = JsonDocument.Parse(line.AsSpan(6).ToString());
                            var root = doc.RootElement;
                            var type = root.TryGetProperty("type", out var t) ? t.GetString() ?? "" : "";
                            var entityId = root.TryGetProperty("entityId", out var eid) ? eid.GetString() : null;
                            int? col = root.TryGetProperty("col", out var c) && c.ValueKind == JsonValueKind.Number ? c.GetInt32() : null;
                            int? row = root.TryGetProperty("row", out var r) && r.ValueKind == JsonValueKind.Number ? r.GetInt32() : null;
                            var file = root.TryGetProperty("file", out var f) ? f.GetString() : null;
                            if (type is "transform" or "data_saved")
                            {
                                _events.Enqueue(new MiseSceneEvent(type, entityId, col, row, file));
                            }
                            else if (type == "live_command")
                            {
                                var method = root.TryGetProperty("method", out var m) ? m.GetString() : null;
                                bool? paused = null;
                                bool? showGizmos = null;
                                bool? godMode = null;
                                int? frames = null;
                                if (root.TryGetProperty("params", out var p) && p.ValueKind == JsonValueKind.Object)
                                {
                                    if (p.TryGetProperty("paused", out var pv) && (pv.ValueKind is JsonValueKind.True or JsonValueKind.False))
                                        paused = pv.GetBoolean();
                                    if (p.TryGetProperty("show_gizmos", out var gv) && (gv.ValueKind is JsonValueKind.True or JsonValueKind.False))
                                        showGizmos = gv.GetBoolean();
                                    if (p.TryGetProperty("god_mode", out var gdv) && (gdv.ValueKind is JsonValueKind.True or JsonValueKind.False))
                                        godMode = gdv.GetBoolean();
                                    if (p.TryGetProperty("frames", out var fv) && fv.ValueKind == JsonValueKind.Number)
                                        frames = fv.GetInt32();
                                }
                                if (!string.IsNullOrEmpty(method))
                                {
                                    _events.Enqueue(new MiseSceneEvent(type, null, null, null, null, method, paused, showGizmos, godMode, frames));
                                }
                            }
                        }
                        catch
                        {
                            // ignore malformed SSE payloads
                        }
                    }
                }
                catch
                {
                    Connected = false;
                    try { await Task.Delay(1500, _cts.Token); } catch { break; }
                }
            }
        });
    }

    public bool TryDequeueEvent(out MiseSceneEvent ev) => _events.TryDequeue(out ev!);

    public void PushLiveState(
        bool paused,
        bool showGizmos,
        bool godMode,
        double totalSec,
        string scene = "bridge_ambush",
        bool force = false)
    {
        if (!force && totalSec - _lastStatePushSec < 4.0) return;
        _lastStatePushSec = totalSec;

        var payload = new
        {
            project = "hexbound",
            engine = "monogame",
            level_id = scene,
            paused,
            show_gizmos = showGizmos,
            god_mode = godMode,
            capabilities = new[]
            {
                "pause",
                "step_frame",
                "debug_overlays",
                "god_mode",
                "refill_vitals",
                "respawn_enemies",
                "reload_data",
            },
        };

        _ = Task.Run(async () =>
        {
            try
            {
                using var content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
                await _http.PostAsync($"{_apiBase}/api/game/live-state", content);
            }
            catch
            {
                // sidecar offline — ignore
            }
        });
    }

    public void RecordFrameMs(double frameMs, double totalSec, string scene = "bridge_ambush")
    {
        _frameSamples.Add(Math.Clamp(frameMs, 1.0, 100.0));
        if (totalSec - _lastPerfPushSec < 1.0 || _frameSamples.Count == 0) return;

        var batch = _frameSamples.ToArray();
        _frameSamples.Clear();
        _lastPerfPushSec = totalSec;

        var payload = new
        {
            engine = "monogame",
            scene,
            target_fps = 60,
            frames = batch.Select((ms, idx) => new
            {
                t_ms = Math.Round(Math.Max(0.0, (totalSec - (batch.Length - idx) * 0.0166) * 1000.0), 2),
                frame_ms = Math.Round(ms, 2),
            }).ToArray(),
        };

        _ = Task.Run(async () =>
        {
            try
            {
                using var content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
                await _http.PostAsync($"{_apiBase}/api/perf/ingest", content);
            }
            catch
            {
                // sidecar offline — ignore
            }
        });
    }

    public static string SavePlaytestCapture(
        RenderTarget2D frame,
        string workspaceRoot,
        bool paused,
        object metaPayload,
        string? stemOverride = null)
    {
        var capturesDir = Path.Combine(workspaceRoot, "docs", "captures");
        Directory.CreateDirectory(capturesDir);
        var stem = string.IsNullOrWhiteSpace(stemOverride)
            ? $"hexbound_{DateTime.UtcNow:yyyyMMdd_HHmmss_fff}"
            : stemOverride;
        var pngPath = Path.Combine(capturesDir, $"{stem}.png");
        var metaPath = Path.Combine(capturesDir, $"{stem}.meta.json");

        using (var fs = File.Create(pngPath))
        {
            frame.SaveAsPng(fs, frame.Width, frame.Height);
        }

        var json = JsonSerializer.Serialize(metaPayload, new JsonSerializerOptions { WriteIndented = true });
        File.WriteAllText(metaPath, json);
        return pngPath;
    }

    public void Dispose()
    {
        _cts.Cancel();
        _cts.Dispose();
        _http.Dispose();
    }
}
