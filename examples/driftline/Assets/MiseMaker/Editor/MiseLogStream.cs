#if UNITY_EDITOR
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using UnityEditor;
using UnityEditor.Compilation;
using UnityEngine;

namespace MiseMaker.Editor
{
    /// <summary>
    /// Streams Unity Editor, Play Mode, and C# Compiler logs live to Mise Maker Studio's Logs drawer
    /// and MCP game_control(action="logs", stream="unity").
    /// Zero GameObject setup required — runs automatically via [InitializeOnLoad] and flushes batches
    /// off the main thread so Editor performance is unaffected (silently no-ops when Studio is offline).
    /// </summary>
    [InitializeOnLoad]
    public static class MiseLogStream
    {
        private const string SidecarUrl = "http://127.0.0.1:4174/api/game/logs/ingest";
        private const string ProjectSlug = "driftline";
        private const string PrefEnabledKey = "MiseMaker.LogStream.Enabled";
        private const string PrefInfoKey = "MiseMaker.LogStream.IncludeInfo";
        private const string MenuEnabledPath = "Mise Maker/Stream Logs to Studio";
        private const string MenuInfoPath = "Mise Maker/Stream Info Logs";

        private sealed class PendingLog
        {
            public string Level;
            public string Source;
            public string Message;
            public string Stack;
        }

        private static readonly ConcurrentQueue<PendingLog> Queue = new ConcurrentQueue<PendingLog>();
        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(1500) };

        private static volatile bool _enabled = true;
        private static volatile bool _includeInfo = true;
        private static volatile bool _isPlaying = false;
        private static int _flushInFlight = 0;
        private static double _lastFlushTime = 0d;

        static MiseLogStream()
        {
            _enabled = EditorPrefs.GetBool(PrefEnabledKey, true);
            _includeInfo = EditorPrefs.GetBool(PrefInfoKey, true);
            _isPlaying = EditorApplication.isPlayingOrWillChangePlaymode;

            Application.logMessageReceivedThreaded -= OnLogMessageThreaded;
            Application.logMessageReceivedThreaded += OnLogMessageThreaded;
            CompilationPipeline.assemblyCompilationFinished -= OnAssemblyCompilationFinished;
            CompilationPipeline.assemblyCompilationFinished += OnAssemblyCompilationFinished;
            EditorApplication.playModeStateChanged -= OnPlayModeStateChanged;
            EditorApplication.playModeStateChanged += OnPlayModeStateChanged;
            EditorApplication.update -= OnEditorUpdate;
            EditorApplication.update += OnEditorUpdate;
        }

        [MenuItem(MenuEnabledPath)]
        private static void ToggleEnabled()
        {
            _enabled = !_enabled;
            EditorPrefs.SetBool(PrefEnabledKey, _enabled);
            Menu.SetChecked(MenuEnabledPath, _enabled);
        }

        [MenuItem(MenuEnabledPath, true)]
        private static bool ToggleEnabledValidate()
        {
            Menu.SetChecked(MenuEnabledPath, _enabled);
            return true;
        }

        [MenuItem(MenuInfoPath)]
        private static void ToggleIncludeInfo()
        {
            _includeInfo = !_includeInfo;
            EditorPrefs.SetBool(PrefInfoKey, _includeInfo);
            Menu.SetChecked(MenuInfoPath, _includeInfo);
        }

        [MenuItem(MenuInfoPath, true)]
        private static bool ToggleIncludeInfoValidate()
        {
            Menu.SetChecked(MenuInfoPath, _includeInfo);
            return true;
        }

        private static void OnPlayModeStateChanged(PlayModeStateChange state)
        {
            _isPlaying = state == PlayModeStateChange.EnteredPlayMode || state == PlayModeStateChange.ExitingEditMode;
        }

        private static void OnLogMessageThreaded(string condition, string stackTrace, LogType type)
        {
            if (!_enabled || string.IsNullOrWhiteSpace(condition)) return;
            string level;
            if (type == LogType.Error || type == LogType.Exception || type == LogType.Assert) level = "error";
            else if (type == LogType.Warning) level = "warn";
            else if (_includeInfo) level = "info";
            else return;

            if (Queue.Count >= 200) return;
            Queue.Enqueue(new PendingLog
            {
                Level = level,
                Source = _isPlaying ? "unity-play" : "unity-editor",
                Message = condition,
                Stack = level == "info" ? string.Empty : (stackTrace ?? string.Empty),
            });
        }

        private static void OnAssemblyCompilationFinished(string assemblyPath, CompilerMessage[] messages)
        {
            if (!_enabled || messages == null || messages.Length == 0) return;
            foreach (var msg in messages)
            {
                if (string.IsNullOrWhiteSpace(msg.message)) continue;
                string level = msg.type == CompilerMessageType.Error ? "error" : "warn";
                string loc = !string.IsNullOrEmpty(msg.file) ? $"{msg.file}({msg.line},{msg.column}): " : string.Empty;
                if (Queue.Count >= 200) break;
                Queue.Enqueue(new PendingLog
                {
                    Level = level,
                    Source = "unity-compiler",
                    Message = loc + msg.message,
                    Stack = string.Empty,
                });
            }
        }

        private static void OnEditorUpdate()
        {
            _isPlaying = EditorApplication.isPlayingOrWillChangePlaymode;
            if (!_enabled || Queue.IsEmpty) return;
            double now = EditorApplication.timeSinceStartup;
            if (now - _lastFlushTime < 0.35d) return;
            if (Interlocked.CompareExchange(ref _flushInFlight, 1, 0) != 0) return;
            _lastFlushTime = now;

            var drained = new List<PendingLog>(64);
            while (drained.Count < 100 && Queue.TryDequeue(out var item))
            {
                drained.Add(item);
            }
            if (drained.Count == 0)
            {
                Interlocked.Exchange(ref _flushInFlight, 0);
                return;
            }

            string payload = BuildBatchJson(drained);
            Task.Run(async () =>
            {
                try
                {
                    using var req = new HttpRequestMessage(HttpMethod.Post, SidecarUrl);
                    req.Headers.TryAddWithoutValidation("X-Mise-Project", ProjectSlug);
                    req.Content = new StringContent(payload, Encoding.UTF8, "application/json");
                    using var resp = await Http.SendAsync(req).ConfigureAwait(false);
                }
                catch
                {
                    // Silently ignore when Mise Maker Studio sidecar is offline
                }
                finally
                {
                    Interlocked.Exchange(ref _flushInFlight, 0);
                }
            });
        }

        private static string BuildBatchJson(List<PendingLog> items)
        {
            // Collapse consecutive identical messages within the batch before sending
            var collapsed = new List<(PendingLog item, int count)>(items.Count);
            foreach (var it in items)
            {
                if (collapsed.Count > 0)
                {
                    var prev = collapsed[collapsed.Count - 1];
                    if (prev.item.Level == it.Level &&
                        prev.item.Source == it.Source &&
                        prev.item.Message == it.Message &&
                        prev.item.Stack == it.Stack)
                    {
                        collapsed[collapsed.Count - 1] = (prev.item, prev.count + 1);
                        continue;
                    }
                }
                collapsed.Add((it, 1));
            }

            var sb = new StringBuilder(collapsed.Count * 220 + 64);
            sb.Append("{\"project\":\"").Append(Escape(ProjectSlug)).Append("\",\"entries\":[");
            for (int i = 0; i < collapsed.Count; i++)
            {
                if (i > 0) sb.Append(',');
                var (it, count) = collapsed[i];
                sb.Append("{\"stream\":\"unity\",\"level\":\"").Append(it.Level)
                  .Append("\",\"source\":\"").Append(Escape(it.Source))
                  .Append("\",\"message\":\"").Append(Escape(it.Message));
                if (!string.IsNullOrEmpty(it.Stack))
                {
                    sb.Append("\",\"stack\":\"").Append(Escape(it.Stack));
                }
                sb.Append("\"");
                if (count > 1) sb.Append(",\"count\":").Append(count);
                sb.Append('}');
            }
            sb.Append("]}");
            return sb.ToString();
        }

        private static string Escape(string s)
        {
            return (s ?? string.Empty)
                .Replace("\\", "\\\\")
                .Replace("\"", "\\\"")
                .Replace("\n", "\\n")
                .Replace("\r", "");
        }
    }
}
#endif
