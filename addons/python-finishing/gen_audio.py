#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["soundfile"]
# ///
"""Local audio finishing (ffmpeg DSP), foley variation/layering, staging candidate promotion, and optional CLI hooks."""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from audio_master import (  # noqa: E402
    _encode_wav_to_ogg_vorbis,
    find_ffmpeg,
    finish_sfx_clip,
    master_music_loop,
    probe_audio_duration,
    probe_audio_peak_db,
)
from pipeline_config import (  # noqa: E402
    DEFAULT_LEVEL,
    DEFAULT_PROJECT,
    get_local_raw_audio_dir,
    load_pipeline_config,
)


def _maybe_push_to_drive(
    path: Path,
    *,
    kind: str,
    project: str,
    level: str,
    subdir: str | None = None,
    tags: list[str] | None = None,
    source_prompt: str = "",
) -> None:
    """Invoke local-only drive_sync.py if present; skip cleanly when absent."""
    sync_script = SCRIPT_DIR / "drive_sync.py"
    if not sync_script.is_file():
        print("[audio] Skipping --sync-drive (optional local tools/drive_sync.py not present).", file=sys.stderr)
        return
    cmd = [
        sys.executable,
        str(sync_script),
        "push",
        str(path),
        "--kind",
        kind,
        "--project",
        project,
        "--level",
        level,
        "--force",
    ]
    if subdir:
        cmd.extend(["--subdir", subdir])
    if tags:
        for tag in tags:
            cmd.extend(["--tag", tag])
    if source_prompt:
        cmd.extend(["--prompt", source_prompt[:240]])
    subprocess.run(cmd, check=True)


# Default finishing presets (overridable per-project in pipeline.config.json).
AUDIO_PRESETS: dict[str, dict[str, Any]] = {
    "ui": {
        "mode": "sfx",
        "max_duration": 0.22,
        "target_lufs": -16.0,
        "highpass_hz": 80.0,
        "lowpass_hz": 4000.0,
        "fade_in_sec": 0.0,
        "fade_out_sec": 0.05,
        "trim_silence": True,
    },
    "whoosh_light": {
        "mode": "sfx",
        "max_duration": 0.28,
        "target_lufs": -15.0,
        "highpass_hz": 100.0,
        "lowpass_hz": 7500.0,
        "fade_in_sec": 0.0,
        "fade_out_sec": 0.06,
        "trim_silence": True,
    },
    "whoosh_heavy": {
        "mode": "sfx",
        "max_duration": 0.44,
        "target_lufs": -14.0,
        "highpass_hz": 35.0,
        "lowpass_hz": 3400.0,
        "fade_in_sec": 0.0,
        "fade_out_sec": 0.09,
        "trim_silence": True,
    },
    "impact_dry": {
        "mode": "sfx",
        "max_duration": 0.30,
        "target_lufs": -13.5,
        "highpass_hz": 60.0,
        "lowpass_hz": 8000.0,
        "fade_in_sec": 0.0,
        "fade_out_sec": 0.06,
        "trim_silence": True,
    },
    "impact_sub": {
        "mode": "sfx",
        "max_duration": 0.28,
        "target_lufs": -13.0,
        "highpass_hz": 30.0,
        "lowpass_hz": 2400.0,
        "fade_in_sec": 0.0,
        "fade_out_sec": 0.06,
        "trim_silence": True,
    },
    "impact_metal": {
        "mode": "sfx",
        "max_duration": 0.65,
        "target_lufs": -13.0,
        "highpass_hz": 140.0,
        "lowpass_hz": 10500.0,
        "fade_in_sec": 0.0,
        "fade_out_sec": 0.11,
        "trim_silence": True,
    },
    "vocal": {
        "mode": "sfx",
        "max_duration": 1.60,
        "target_lufs": -13.0,
        "highpass_hz": 60.0,
        "lowpass_hz": 9500.0,
        "fade_in_sec": 0.015,
        "fade_out_sec": 0.12,
        "trim_silence": True,
    },
    "ambience": {
        "mode": "sfx",
        "target_lufs": -22.0,
        "highpass_hz": 35.0,
        "lowpass_hz": 8500.0,
        "loop_crossfade": 3.0,
        "trim_silence": True,
    },
    "music": {
        "mode": "music",
        "target_lufs": -16.0,
        "crossfade_sec": 4.0,
        "lowpass_hz": None,
        "trim_edges": True,
    },
}


def get_effective_audio_presets() -> dict[str, dict[str, Any]]:
    """Merge built-in AUDIO_PRESETS with any custom/edited presets in `<game-dir>/pipeline.config.json`."""
    merged = {k: dict(v) for k, v in AUDIO_PRESETS.items()}
    pipe_cfg = load_pipeline_config()
    custom = pipe_cfg.get("audio", {}).get("presets", {})
    if isinstance(custom, dict):
        for name, cfg in custom.items():
            if isinstance(cfg, dict):
                base = dict(merged.get(name, {}))
                base.update(cfg)
                merged[name] = base
    return merged


def resolve_preset_params(preset_name: str | None, overrides: dict[str, Any]) -> dict[str, Any]:
    """Merge an optional named preset with explicit non-None CLI overrides."""
    effective_presets = get_effective_audio_presets()
    params: dict[str, Any] = {
        "mode": "sfx",
        "max_duration": None,
        "target_lufs": -14.0,
        "highpass_hz": 35.0,
        "lowpass_hz": None,
        "fade_in_sec": 0.0,
        "fade_out_sec": 0.06,
        "trim_silence": True,
        "crossfade_sec": 4.0,
        "loop_crossfade": None,
    }
    if preset_name:
        if preset_name not in effective_presets:
            raise ValueError(f"Unknown audio preset: {preset_name}")
        params.update(effective_presets[preset_name])
    for key, val in overrides.items():
        if val is not None:
            params[key] = val
    return params


def archive_raw_audio(
    source_path: Path,
    *,
    canonical_stem: str,
    mode: str,
    project: str,
    level: str,
) -> Path:
    """Archive a high-res raw WAV copy in the local raw audio cache."""
    subdir = "music" if mode == "music" else "sfx"
    raw_dir = get_local_raw_audio_dir(project, level) / subdir
    raw_dir.mkdir(parents=True, exist_ok=True)
    dst_wav = raw_dir / f"{canonical_stem}.wav"
    if source_path.resolve() == dst_wav.resolve():
        return dst_wav
    if source_path.suffix.lower() == ".wav":
        shutil.copy2(source_path, dst_wav)
    else:
        ffmpeg = find_ffmpeg()
        subprocess.run(
            [ffmpeg, "-y", "-i", str(source_path), "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", str(dst_wav)],
            check=True,
            capture_output=True,
            text=True,
        )
    return dst_wav


def apply_local_dsp_variation(
    input_wav: Path,
    output_wav: Path,
    *,
    pitch: float = 1.0,
    layer_path: Path | None = None,
    layer_gain_db: float = -4.0,
    sample_rate: int = 44100,
) -> Path:
    """Apply fast local pitch/speed shift and/or two-stem foley layering into a temp WAV."""
    ffmpeg = find_ffmpeg()
    output_wav.parent.mkdir(parents=True, exist_ok=True)

    if layer_path is None:
        filters: list[str] = []
        if abs(pitch - 1.0) > 1e-4:
            shifted_sr = max(8000, int(round(sample_rate * pitch)))
            filters.append(f"asetrate={shifted_sr}")
            filters.append(f"aresample={sample_rate}")
        cmd = [ffmpeg, "-y", "-i", str(input_wav)]
        if filters:
            cmd.extend(["-af", ",".join(filters)])
        cmd.extend(["-ar", str(sample_rate), "-ac", "2", "-c:a", "pcm_s16le", str(output_wav)])
        subprocess.run(cmd, check=True, capture_output=True, text=True)
        return output_wav

    primary_chain = f"[0:a]aresample={sample_rate}"
    if abs(pitch - 1.0) > 1e-4:
        shifted_sr = max(8000, int(round(sample_rate * pitch)))
        primary_chain += f",asetrate={shifted_sr},aresample={sample_rate}"
    primary_chain += "[a0]"
    secondary_chain = f"[1:a]aresample={sample_rate},volume={layer_gain_db:.1f}dB[a1]"
    filter_complex = f"{primary_chain};{secondary_chain};[a0][a1]amix=inputs=2:duration=longest:normalize=0[out]"
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(input_wav),
        "-i",
        str(layer_path),
        "-filter_complex",
        filter_complex,
        "-map",
        "[out]",
        "-ar",
        str(sample_rate),
        "-ac",
        "2",
        "-c:a",
        "pcm_s16le",
        str(output_wav),
    ]
    subprocess.run(cmd, check=True, capture_output=True, text=True)
    return output_wav


def finish_and_archive(
    input_path: Path,
    output_path: Path,
    *,
    preset: str | None = None,
    mode: str | None = None,
    max_duration: float | None = None,
    target_lufs: float | None = None,
    highpass_hz: float | None = None,
    lowpass_hz: float | None = None,
    fade_in_sec: float | None = None,
    fade_out_sec: float | None = None,
    trim_silence: bool | None = None,
    crossfade_sec: float | None = None,
    loop_crossfade: float | None = None,
    pitch: float = 1.0,
    layer_path: Path | None = None,
    layer_gain_db: float = -4.0,
    project: str = DEFAULT_PROJECT,
    level: str = DEFAULT_LEVEL,
    archive_raw: bool = True,
    sync_drive: bool = False,
    tags: list[str] | None = None,
    prompt: str = "",
) -> tuple[Path, Path | None]:
    """Unified audio finishing + raw archival."""
    params = resolve_preset_params(
        preset,
        {
            "mode": mode,
            "max_duration": max_duration,
            "target_lufs": target_lufs,
            "highpass_hz": highpass_hz,
            "lowpass_hz": lowpass_hz,
            "fade_in_sec": fade_in_sec,
            "fade_out_sec": fade_out_sec,
            "trim_silence": trim_silence,
            "crossfade_sec": crossfade_sec,
            "loop_crossfade": loop_crossfade,
        },
    )
    eff_mode = str(params["mode"])
    raw_archived: Path | None = None

    with tempfile.TemporaryDirectory(prefix="gen_audio_") as tmp:
        working_src = input_path
        if abs(pitch - 1.0) > 1e-4 or layer_path is not None:
            working_src = Path(tmp) / "varied.wav"
            apply_local_dsp_variation(
                input_path,
                working_src,
                pitch=pitch,
                layer_path=layer_path,
                layer_gain_db=layer_gain_db,
            )

        if archive_raw:
            raw_archived = archive_raw_audio(
                working_src,
                canonical_stem=output_path.stem,
                mode=eff_mode,
                project=project,
                level=level,
            )

        if eff_mode == "music":
            master_music_loop(
                working_src,
                output_path,
                crossfade_sec=float(params["crossfade_sec"]),
                target_lufs=float(params["target_lufs"]),
                lowpass_hz=params["lowpass_hz"],
                trim_edges=bool(params.get("trim_edges", True)),
            )
        else:
            finish_sfx_clip(
                working_src,
                output_path,
                max_duration=params["max_duration"],
                trim_silence=bool(params["trim_silence"]),
                target_lufs=float(params["target_lufs"]),
                highpass_hz=float(params["highpass_hz"]),
                lowpass_hz=params["lowpass_hz"],
                fade_in_sec=float(params["fade_in_sec"]),
                fade_out_sec=float(params["fade_out_sec"]),
                loop_crossfade=params["loop_crossfade"],
            )

    if sync_drive:
        subdir = "music" if eff_mode == "music" else None
        raw_subdir = "music" if eff_mode == "music" else "sfx"
        eff_tags = list(tags or [eff_mode, output_path.stem])
        _maybe_push_to_drive(
            output_path,
            kind="audio",
            project=project,
            level=level,
            subdir=subdir,
            tags=eff_tags,
            source_prompt=prompt,
        )
        if raw_archived is not None and raw_archived.is_file():
            _maybe_push_to_drive(
                raw_archived,
                kind="audio_raw",
                project=project,
                level=level,
                subdir=raw_subdir,
                tags=[*eff_tags, "raw"],
                source_prompt=prompt,
            )
    return output_path, raw_archived


def build_tier3_gemini_api_command(
    *,
    kind: str,
    prompt: str,
    raw_output: Path,
    model: str | None = None,
    voice: str = "Kore",
    gemini_bin: str = "gemini-api",
) -> list[str]:
    """Build a Tier 3 `gemini-api` shell invocation for Lyria 3.5 music or Gemini TTS."""
    if kind == "music":
        cmd = [gemini_bin, "music", prompt, "--out", str(raw_output)]
        if model:
            cmd.extend(["-m", model])
        return cmd
    if kind == "tts":
        cmd = [gemini_bin, "tts", prompt, "-v", voice, "--out", str(raw_output)]
        if model:
            cmd.extend(["-m", model])
        return cmd
    raise ValueError(f"Unsupported Tier 3 audio kind: {kind}")


def promote_candidate_entry(
    *,
    candidate_finished: Path,
    output_path: Path,
    candidate_raw: Path | None = None,
    mode: str = "sfx",
    project: str = DEFAULT_PROJECT,
    level: str = DEFAULT_LEVEL,
    sync_drive: bool = False,
    tags: list[str] | None = None,
    prompt: str = "",
    min_peak_db: float = -45.0,
) -> tuple[Path, Path | None]:
    """Promote an auditioned staging candidate into canonical assets/audio/ + raw cache."""
    if not candidate_finished.is_file():
        raise FileNotFoundError(f"Candidate audio not found: {candidate_finished}")
    peak_db = probe_audio_peak_db(candidate_finished)
    if peak_db < min_peak_db:
        raise ValueError(
            f"Refusing to promote silent candidate {candidate_finished} "
            f"(peak={peak_db:.1f} dB < {min_peak_db:.1f} dB)"
        )
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if candidate_finished.suffix.lower() == output_path.suffix.lower():
        shutil.copy2(candidate_finished, output_path)
    elif output_path.suffix.lower() == ".ogg" and candidate_finished.suffix.lower() == ".wav":
        _encode_wav_to_ogg_vorbis(candidate_finished, output_path)
    else:
        ffmpeg = find_ffmpeg()
        subprocess.run(
            [ffmpeg, "-y", "-i", str(candidate_finished), "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", str(output_path)],
            check=True,
            capture_output=True,
            text=True,
        )

    raw_archived: Path | None = None
    if candidate_raw is not None and candidate_raw.is_file():
        raw_archived = archive_raw_audio(
            candidate_raw,
            canonical_stem=output_path.stem,
            mode=mode,
            project=project,
            level=level,
        )

    if sync_drive:
        subdir = "music" if mode == "music" else None
        raw_subdir = "music" if mode == "music" else "sfx"
        eff_tags = list(tags or [mode, output_path.stem])
        _maybe_push_to_drive(
            output_path,
            kind="audio",
            project=project,
            level=level,
            subdir=subdir,
            tags=eff_tags,
            source_prompt=prompt,
        )
        if raw_archived is not None and raw_archived.is_file():
            _maybe_push_to_drive(
                raw_archived,
                kind="audio_raw",
                project=project,
                level=level,
                subdir=raw_subdir,
                tags=[*eff_tags, "raw"],
                source_prompt=prompt,
            )
    return output_path, raw_archived


def run_finish(args: argparse.Namespace) -> int:
    if not args.input.is_file():
        print(f"Error: input audio not found: {args.input}", file=sys.stderr)
        return 2
    out_path, raw_path = finish_and_archive(
        args.input,
        args.output,
        preset=args.preset,
        mode=args.mode,
        max_duration=args.max_duration,
        target_lufs=args.target_lufs,
        highpass_hz=args.highpass_hz,
        lowpass_hz=args.lowpass_hz,
        fade_in_sec=args.fade_in,
        fade_out_sec=args.fade_out,
        trim_silence=(False if args.no_trim else None),
        crossfade_sec=args.crossfade,
        loop_crossfade=(args.crossfade if args.loop else None),
        pitch=args.pitch,
        layer_path=args.layer,
        layer_gain_db=args.layer_gain_db,
        project=args.project,
        level=args.level,
        archive_raw=not args.no_archive_raw,
        sync_drive=args.sync_drive,
        tags=args.tag or None,
        prompt=args.prompt,
    )
    dur = probe_audio_duration(out_path)
    print(f"[audio] Finished -> {out_path} ({dur:.2f}s)")
    if raw_path is not None:
        print(f"[audio] Archived raw -> {raw_path}")
    return 0


def run_promote(args: argparse.Namespace) -> int:
    if args.selections:
        specs = json.loads(args.selections.read_text(encoding="utf-8"))
        if isinstance(specs, dict):
            specs = specs.get("items", [])
    else:
        if not args.candidate or not args.output:
            print("Error: pass --selections <json> or both --candidate and --output", file=sys.stderr)
            return 2
        specs = [
            {
                "candidate": str(args.candidate),
                "raw": str(args.raw) if args.raw else None,
                "output": str(args.output),
                "mode": args.mode,
                "prompt": args.prompt,
                "tags": args.tag or None,
            }
        ]

    for spec in specs:
        out_path, raw_path = promote_candidate_entry(
            candidate_finished=Path(spec["candidate"]),
            output_path=Path(spec["output"]),
            candidate_raw=Path(spec["raw"]) if spec.get("raw") else None,
            mode=str(spec.get("mode", args.mode)),
            project=args.project,
            level=args.level,
            sync_drive=args.sync_drive,
            tags=spec.get("tags"),
            prompt=str(spec.get("prompt", "")),
        )
        print(f"[promote] {spec['candidate']} -> {out_path}" + (f" (raw: {raw_path})" if raw_path else ""))
    return 0


def run_tier3(args: argparse.Namespace) -> int:
    gemini_bin = shutil.which("gemini-api") or "gemini-api"
    with tempfile.TemporaryDirectory(prefix="tier3_audio_") as tmp:
        raw_out = Path(tmp) / f"{args.output.stem}_raw.wav"
        cmd = build_tier3_gemini_api_command(
            kind=args.kind,
            prompt=args.prompt,
            raw_output=raw_out,
            model=args.model,
            voice=args.voice,
            gemini_bin=gemini_bin,
        )
        if args.dry_run:
            print(json.dumps({"command": cmd, "output": str(args.output), "preset": args.preset}, indent=2))
            return 0
        if not shutil.which("gemini-api"):
            print("Error: `gemini-api` CLI not found on PATH. Install it per the gemini-api-cli skill.", file=sys.stderr)
            return 2
        proc = subprocess.run(cmd, check=True, capture_output=True, text=True)
        generated_path = Path(proc.stdout.strip().splitlines()[-1]) if proc.stdout.strip() else raw_out
        if not generated_path.is_file():
            matches = list(Path(tmp).glob(f"{args.output.stem}_raw.*"))
            if not matches:
                print(f"Error: Tier 3 generation did not produce an audio file in {tmp}", file=sys.stderr)
                return 1
            generated_path = matches[0]
        eff_preset = args.preset or ("music" if args.kind == "music" else "vocal")
        out_path, raw_path = finish_and_archive(
            generated_path,
            args.output,
            preset=eff_preset,
            mode="music" if args.kind == "music" else "sfx",
            project=args.project,
            level=args.level,
            archive_raw=True,
            sync_drive=args.sync_drive,
            tags=[args.kind, "tier3", args.model or ("lyria-3.5" if args.kind == "music" else "gemini-tts"), args.output.stem],
            prompt=args.prompt,
        )
        dur = probe_audio_duration(out_path)
        print(f"[tier3] Finished -> {out_path} ({dur:.2f}s)")
        if raw_path is not None:
            print(f"[tier3] Archived raw -> {raw_path}")
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Local audio finishing/DSP (ffmpeg + soundfile), candidate promotion, and optional CLI hooks."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_fin = sub.add_parser("finish", help="Master/EQ/trim/vary an audio file and optionally archive raw WAV.")
    p_fin.add_argument("--input", required=True, type=Path, help="Input WAV/OGG/MP3 audio file.")
    p_fin.add_argument("--output", required=True, type=Path, help="Canonical output path under assets/audio/.")
    p_fin.add_argument("--preset", choices=tuple(AUDIO_PRESETS.keys()), default=None)
    p_fin.add_argument("--mode", choices=("sfx", "music"), default=None)
    p_fin.add_argument("--max-duration", type=float, default=None)
    p_fin.add_argument("--target-lufs", type=float, default=None)
    p_fin.add_argument("--highpass-hz", type=float, default=None)
    p_fin.add_argument("--lowpass-hz", type=float, default=None)
    p_fin.add_argument("--fade-in", type=float, default=None)
    p_fin.add_argument("--fade-out", type=float, default=None)
    p_fin.add_argument("--crossfade", type=float, default=None)
    p_fin.add_argument("--loop", action="store_true", help="Crossfade SFX into a seamless ambient loop.")
    p_fin.add_argument("--no-trim", action="store_true")
    p_fin.add_argument("--pitch", type=float, default=1.0, help="Local DSP pitch/speed multiplier (e.g. 0.92 or 1.08).")
    p_fin.add_argument("--layer", type=Path, default=None, help="Optional second pipeline stem to layer underneath.")
    p_fin.add_argument("--layer-gain-db", type=float, default=-4.0, help="Gain in dB for --layer stem.")
    p_fin.add_argument("--no-archive-raw", action="store_true")
    p_fin.add_argument("--project", default=DEFAULT_PROJECT)
    p_fin.add_argument("--level", default=DEFAULT_LEVEL)
    p_fin.add_argument("--prompt", default="")
    p_fin.add_argument("--tag", action="append", default=[])
    p_fin.add_argument("--sync-drive", action="store_true")

    p_prom = sub.add_parser("promote", help="Promote auditioned staging candidate clip(s) into canonical assets/audio/.")
    p_prom.add_argument("--selections", type=Path, default=None, help="JSON list/dict of candidate promotion specs.")
    p_prom.add_argument("--candidate", type=Path, default=None, help="Single winning finished candidate path.")
    p_prom.add_argument("--raw", type=Path, default=None, help="Matching raw WAV stem for archival.")
    p_prom.add_argument("--output", type=Path, default=None, help="Canonical output path under assets/audio/.")
    p_prom.add_argument("--mode", choices=("sfx", "music"), default="sfx")
    p_prom.add_argument("--project", default=DEFAULT_PROJECT)
    p_prom.add_argument("--level", default=DEFAULT_LEVEL)
    p_prom.add_argument("--prompt", default="")
    p_prom.add_argument("--tag", action="append", default=[])
    p_prom.add_argument("--sync-drive", action="store_true")

    p_t3 = sub.add_parser("tier3", help="Generate hero music (Lyria 3.5) or voice (Gemini TTS) via gemini-api CLI.")
    p_t3.add_argument("--kind", choices=("music", "tts"), required=True)
    p_t3.add_argument("--prompt", required=True)
    p_t3.add_argument("--output", required=True, type=Path)
    p_t3.add_argument("--model", default=None, help="Override default gemini-api model (e.g. lyria-3.5).")
    p_t3.add_argument("--voice", default="Kore", help="Voice name for --kind tts.")
    p_t3.add_argument("--preset", choices=tuple(AUDIO_PRESETS.keys()), default=None)
    p_t3.add_argument("--project", default=DEFAULT_PROJECT)
    p_t3.add_argument("--level", default=DEFAULT_LEVEL)
    p_t3.add_argument("--sync-drive", action="store_true")
    p_t3.add_argument("--dry-run", action="store_true")

    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.command == "finish":
        return run_finish(args)
    if args.command == "promote":
        return run_promote(args)
    if args.command == "tier3":
        return run_tier3(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
