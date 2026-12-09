#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["soundfile"]
# ///
"""Tier 2 Colab GPU generative audio pipeline (ACE-Step music + TangoFlux SFX) with ffmpeg mastering & Drive sync."""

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

from colab_session import ColabSession  # noqa: E402
from pipeline_config import (  # noqa: E402
    COLAB_HF_CACHE_DIR,
    DEFAULT_LEVEL,
    DEFAULT_PROJECT,
    DRIVE_MOUNT_ROOT,
    get_local_raw_audio_dir,
    resolve_asset_drive_segments,
)


def find_ffmpeg() -> str:
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    raise RuntimeError("Could not find `ffmpeg` on PATH. Install it with: brew install ffmpeg")


def find_ffprobe() -> str:
    exe = shutil.which("ffprobe")
    if exe:
        return exe
    raise RuntimeError("Could not find `ffprobe` on PATH. Install it with: brew install ffmpeg")


def probe_audio_peak_db(path: Path) -> float:
    """Measure peak amplitude (dBFS) using ffmpeg volumedetect (returns -91.0 for pure silence)."""
    import re

    ffmpeg = find_ffmpeg()
    proc = subprocess.run(
        [ffmpeg, "-i", str(path), "-af", "volumedetect", "-f", "null", "-"],
        capture_output=True,
        text=True,
    )
    match = re.search(r"max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", proc.stderr)
    return float(match.group(1)) if match else -91.0


def probe_audio_duration(path: Path) -> float:
    ffprobe = find_ffprobe()
    proc = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(proc.stdout.strip())


def _encode_wav_to_ogg_vorbis(wav_path: Path, ogg_path: Path) -> None:
    """Encode a mastered PCM WAV to studio-grade Ogg Vorbis via chunked libsndfile streaming."""
    import soundfile as sf

    ogg_path.parent.mkdir(parents=True, exist_ok=True)
    with sf.SoundFile(str(wav_path), "r") as inp:
        with sf.SoundFile(
            str(ogg_path),
            "w",
            samplerate=inp.samplerate,
            channels=inp.channels,
            format="OGG",
            subtype="VORBIS",
        ) as out:
            while True:
                block = inp.read(65536, dtype="float32")
                if len(block) == 0:
                    break
                out.write(block)


def build_music_loop_ffmpeg_cmd(
    input_wav: Path,
    output_wav: Path,
    *,
    duration_sec: float,
    crossfade_sec: float = 4.0,
    target_lufs: float = -16.0,
    lowpass_hz: float | None = None,
    sample_rate: int = 48000,
    ffmpeg_bin: str = "ffmpeg",
) -> list[str]:
    """Construct ffmpeg command to master & equal-power crossfade a music/ambience track into a seamless loop WAV."""
    xfade = max(0.25, min(crossfade_sec, duration_sec * 0.25))
    body_dur = max(duration_sec - xfade, xfade + 0.5)

    pre = f"highpass=f=28"
    if lowpass_hz is not None and lowpass_hz > 200.0:
        pre += f",lowpass=f={lowpass_hz:.0f}"
    fc = (
        f"[0:a]{pre},loudnorm=I={target_lufs:.1f}:TP=-1.5:LRA=11,aresample={sample_rate},"
        f"asplit=2[a_body][a_tail];"
        f"[a_tail]atrim=start={body_dur:.3f}:end={duration_sec:.3f},asetpts=PTS-STARTPTS[tail];"
        f"[a_body]atrim=start=0:end={body_dur:.3f},asetpts=PTS-STARTPTS[body];"
        f"[tail][body]acrossfade=d={xfade:.3f}:c1=qsin:c2=qsin[out]"
    )
    return [
        ffmpeg_bin,
        "-y",
        "-i",
        str(input_wav),
        "-filter_complex",
        fc,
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


def build_sfx_finish_ffmpeg_cmd(
    input_wav: Path,
    output_wav: Path,
    *,
    max_duration: float | None = None,
    trim_silence: bool = True,
    target_lufs: float = -14.0,
    highpass_hz: float = 35.0,
    lowpass_hz: float | None = None,
    fade_in_sec: float = 0.0,
    fade_out_sec: float = 0.06,
    sample_rate: int = 44100,
    ffmpeg_bin: str = "ffmpeg",
) -> list[str]:
    """Construct ffmpeg command to trim leading dead air only (never mid-clip), shape EQ, master, and write WAV."""
    filters: list[str] = [f"highpass=f={highpass_hz:.0f}"]
    if lowpass_hz is not None and lowpass_hz > 200.0:
        filters.append(f"lowpass=f={lowpass_hz:.0f}")
    if trim_silence:
        # Trim LEADING dead air only — never use stop_periods=-1 which chops tails after quiet dips
        filters.append("silenceremove=start_periods=1:start_duration=0.02:start_threshold=-38dB")
    if max_duration is not None and max_duration > 0.12:
        filters.append(f"atrim=start=0:end={max_duration:.3f}")
        filters.append("asetpts=PTS-STARTPTS")
        if fade_in_sec > 0.002:
            filters.append(f"afade=t=in:st=0:d={fade_in_sec:.3f}")
        if fade_out_sec > 0.002:
            fade_start = max(0.03, max_duration - fade_out_sec)
            filters.append(f"afade=t=out:st={fade_start:.3f}:d={fade_out_sec:.3f}")
    elif fade_in_sec > 0.002:
        filters.append(f"afade=t=in:st=0:d={fade_in_sec:.3f}")
    filters.append(f"loudnorm=I={target_lufs:.1f}:TP=-1.0:LRA=9")
    filters.append(f"aresample={sample_rate}")

    return [
        ffmpeg_bin,
        "-y",
        "-i",
        str(input_wav),
        "-af",
        ",".join(filters),
        "-ar",
        str(sample_rate),
        "-ac",
        "2",
        "-c:a",
        "pcm_s16le",
        str(output_wav),
    ]


def master_music_loop(
    input_wav: Path,
    output_path: Path,
    *,
    crossfade_sec: float = 4.0,
    target_lufs: float = -16.0,
    lowpass_hz: float | None = None,
    sample_rate: int = 48000,
    trim_edges: bool = True,
) -> Path:
    """Trim outer silence if present, then master & equal-power crossfade into a seamless loop."""
    ffmpeg = find_ffmpeg()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    source = input_wav
    with tempfile.TemporaryDirectory(prefix="music_master_") as tmp:
        tmp_dir = Path(tmp)
        if trim_edges:
            trimmed = tmp_dir / "trimmed.wav"
            subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-i",
                    str(input_wav),
                    "-af",
                    "silenceremove=start_periods=1:start_duration=0.05:start_threshold=-52dB",
                    "-c:a",
                    "pcm_s16le",
                    str(trimmed),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            if trimmed.is_file() and trimmed.stat().st_size > 8192:
                dur_trim = probe_audio_duration(trimmed)
                if dur_trim >= max(crossfade_sec * 3.0, 2.0):
                    source = trimmed

        dur = probe_audio_duration(source)
        wav_target = output_path if output_path.suffix.lower() == ".wav" else (tmp_dir / "mastered.wav")
        cmd = build_music_loop_ffmpeg_cmd(
            source,
            wav_target,
            duration_sec=dur,
            crossfade_sec=crossfade_sec,
            target_lufs=target_lufs,
            lowpass_hz=lowpass_hz,
            sample_rate=sample_rate,
            ffmpeg_bin=ffmpeg,
        )
        subprocess.run(cmd, check=True, capture_output=True, text=True)
        if output_path.suffix.lower() == ".ogg":
            _encode_wav_to_ogg_vorbis(wav_target, output_path)
    peak_db = probe_audio_peak_db(output_path)
    if peak_db < -45.0:
        print(
            f"[sfx] WARNING: {output_path.name} is effectively silent (peak={peak_db:.1f} dB) — do not promote!",
            file=sys.stderr,
        )
    return output_path


def finish_sfx_clip(
    input_wav: Path,
    output_path: Path,
    *,
    max_duration: float | None = None,
    trim_silence: bool = True,
    target_lufs: float = -14.0,
    highpass_hz: float = 35.0,
    lowpass_hz: float | None = None,
    fade_in_sec: float = 0.0,
    fade_out_sec: float = 0.06,
    sample_rate: int = 44100,
    loop_crossfade: float | None = None,
) -> Path:
    """Finish a one-shot SFX clip (or seamless ambient loop when loop_crossfade is set)."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    if loop_crossfade is not None and loop_crossfade > 0.0:
        return master_music_loop(
            input_wav,
            output_path,
            crossfade_sec=loop_crossfade,
            target_lufs=target_lufs,
            lowpass_hz=lowpass_hz,
            sample_rate=sample_rate,
            trim_edges=True,
        )

    ffmpeg = find_ffmpeg()
    with tempfile.TemporaryDirectory(prefix="sfx_finish_") as tmp:
        wav_target = output_path if output_path.suffix.lower() == ".wav" else (Path(tmp) / "finished.wav")
        cmd = build_sfx_finish_ffmpeg_cmd(
            input_wav,
            wav_target,
            max_duration=max_duration,
            trim_silence=trim_silence,
            target_lufs=target_lufs,
            highpass_hz=highpass_hz,
            lowpass_hz=lowpass_hz,
            fade_in_sec=fade_in_sec,
            fade_out_sec=fade_out_sec,
            sample_rate=sample_rate,
            ffmpeg_bin=ffmpeg,
        )
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode != 0 or not wav_target.is_file() or wav_target.stat().st_size < 512:
            fallback_cmd = build_sfx_finish_ffmpeg_cmd(
                input_wav,
                wav_target,
                max_duration=max_duration,
                trim_silence=False,
                target_lufs=target_lufs,
                highpass_hz=highpass_hz,
                lowpass_hz=lowpass_hz,
                fade_in_sec=fade_in_sec,
                fade_out_sec=fade_out_sec,
                sample_rate=sample_rate,
                ffmpeg_bin=ffmpeg,
            )
            subprocess.run(fallback_cmd, check=True, capture_output=True, text=True)
        if output_path.suffix.lower() == ".ogg":
            _encode_wav_to_ogg_vorbis(wav_target, output_path)
    peak_db = probe_audio_peak_db(output_path)
    if peak_db < -45.0:
        print(
            f"[sfx] WARNING: {output_path.name} is effectively silent (peak={peak_db:.1f} dB) — do not promote!",
            file=sys.stderr,
        )
    return output_path


def push_to_drive(
    path: Path,
    *,
    kind: str,
    project: str,
    level: str,
    subdir: str | None = None,
    tags: list[str] | None = None,
    source_prompt: str = "",
) -> None:
    cmd = [
        sys.executable,
        str(SCRIPT_DIR / "drive_sync.py"),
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


def build_music_job_config(args: argparse.Namespace, items: list[dict[str, Any]]) -> dict[str, Any]:
    raw_segs = resolve_asset_drive_segments("audio_raw", project=args.project, level=args.level)
    return {
        "backend": args.backend,
        "model_repo": args.model_repo,
        "project": args.project,
        "level": args.level,
        "steps": args.steps,
        "guidance_scale": args.guidance_scale,
        "hf_cache_dir": "/content/hf_cache" if args.no_mount_drive else COLAB_HF_CACHE_DIR,
        "raw_drive_dir": None if args.no_mount_drive else f"{DRIVE_MOUNT_ROOT}/{'/'.join(raw_segs)}",
        "items": items,
    }


def build_sfx_job_config(args: argparse.Namespace, items: list[dict[str, Any]]) -> dict[str, Any]:
    raw_segs = resolve_asset_drive_segments("audio_raw", project=args.project, level=args.level)
    return {
        "backend": args.backend,
        "model_repo": args.model_repo,
        "project": args.project,
        "level": args.level,
        "steps": args.steps,
        "hf_cache_dir": "/content/hf_cache" if args.no_mount_drive else COLAB_HF_CACHE_DIR,
        "raw_drive_dir": None if args.no_mount_drive else f"{DRIVE_MOUNT_ROOT}/{'/'.join(raw_segs)}",
        "items": items,
    }


def exec_with_retry(sess: ColabSession, remote_script: Path, *, attempts: int = 3) -> None:
    import time
    for attempt in range(1, attempts + 1):
        try:
            sess.exec_file(remote_script, timeout=0.0, include_hf_token=True)
            return
        except Exception as exc:
            if attempt >= attempts:
                raise
            print(f"[colab] Exec attempt {attempt}/{attempts} failed ({exc}); retrying in 8s...", file=sys.stderr, flush=True)
            time.sleep(8.0)


def run_music(args: argparse.Namespace) -> int:
    if args.manifest:
        items = json.loads(args.manifest.read_text(encoding="utf-8"))
        if isinstance(items, dict):
            items = items["items"]
    else:
        items = [
            {
                "name": args.name,
                "prompt": args.prompt,
                "duration": args.duration,
                "seed": args.seed,
                "crossfade": args.crossfade,
                "output": str(args.output or (Path("assets/audio/music") / f"{args.name}.ogg")),
            }
        ]

    job_cfg = build_music_job_config(args, items)
    if args.dry_run:
        print(json.dumps(job_cfg, indent=2))
        return 0

    raw_dir = get_local_raw_audio_dir(args.project, args.level) / "music"
    raw_dir.mkdir(parents=True, exist_ok=True)
    remote_script = SCRIPT_DIR / "colab" / "gen_music_acestep.py"

    with tempfile.TemporaryDirectory(prefix="colab_music_") as tmp_dir:
        cfg_file = Path(tmp_dir) / "music_job.json"
        cfg_file.write_text(json.dumps(job_cfg, indent=2), encoding="utf-8")

        with ColabSession(
            args.session,
            gpu=args.gpu,
            mount_drive=not args.no_mount_drive,
            keep=args.keep,
            reuse_existing=args.reuse_session,
        ) as sess:
            sess.upload(cfg_file, "/content/music_job.json")
            exec_with_retry(sess, remote_script)

            for item in items:
                name = item["name"]
                local_raw = raw_dir / f"{name}.wav"
                sess.download(f"/content/music_out/{name}.wav", local_raw)

                if item.get("output"):
                    out_path = Path(item["output"])
                    master_music_loop(
                        local_raw,
                        out_path,
                        crossfade_sec=float(item.get("crossfade", args.crossfade)),
                        target_lufs=float(item.get("target_lufs", -16.0)),
                        lowpass_hz=item.get("lowpass_hz"),
                    )
                    dur = probe_audio_duration(out_path)
                    print(f"[music] Mastered loop -> {out_path} ({dur:.2f}s)")
                    if args.sync_drive:
                        push_to_drive(
                            local_raw,
                            kind="audio_raw",
                            project=args.project,
                            level=args.level,
                            subdir="music",
                            tags=["music", "raw", args.backend, name],
                            source_prompt=item["prompt"],
                        )
                        push_to_drive(
                            out_path,
                            kind="audio",
                            project=args.project,
                            level=args.level,
                            subdir="music",
                            tags=["music", "loop", args.backend, name],
                            source_prompt=item["prompt"],
                        )
    return 0


def expand_sfx_candidates(
    items: list[dict[str, Any]],
    *,
    candidates: int = 1,
    staging_dir: Path | None = None,
) -> tuple[list[dict[str, Any]], bool]:
    """Expand SFX manifest items into multi-seed audition candidates in a staging directory."""
    if candidates <= 1 and staging_dir is None:
        return items, False
    count = max(1, int(candidates))
    target_dir = staging_dir or (Path(tempfile.gettempdir()) / "dungeon_sfx_candidates")
    expanded: list[dict[str, Any]] = []
    for item_idx, item in enumerate(items):
        base_name = str(item["name"])
        base_seed = int(item.get("seed", 101 + item_idx * 10))
        canon_out = Path(item["output"]) if item.get("output") else (Path("assets/audio") / f"{base_name}.ogg")
        ext = canon_out.suffix or ".ogg"
        for c_idx in range(1, count + 1):
            cand_name = f"{base_name}_c{c_idx}" if count > 1 else base_name
            cand = dict(item)
            cand["name"] = cand_name
            cand["seed"] = base_seed + (c_idx - 1)
            cand["output"] = str(target_dir / f"{cand_name}{ext}")
            cand["canonical_name"] = base_name
            cand["canonical_output"] = str(canon_out)
            expanded.append(cand)
    return expanded, True


def run_sfx(args: argparse.Namespace) -> int:
    if args.manifest:
        items = json.loads(args.manifest.read_text(encoding="utf-8"))
        if isinstance(items, dict):
            items = items["items"]
    else:
        items = [
            {
                "name": args.name,
                "prompt": args.prompt,
                "duration": args.duration,
                "seed": args.seed,
                "output": str(args.output or (Path("assets/audio") / f"{args.name}.ogg")),
            }
        ]

    items, is_staged = expand_sfx_candidates(
        items,
        candidates=args.candidates,
        staging_dir=args.staging_dir,
    )
    job_cfg = build_sfx_job_config(args, items)
    if is_staged:
        # Never push un-auditioned candidates directly into Drive from the Colab VM.
        job_cfg["raw_drive_dir"] = None
    if args.dry_run:
        print(json.dumps(job_cfg, indent=2))
        return 0

    if is_staged:
        staging_root = Path(items[0]["output"]).parent
        raw_dir = staging_root / "raw"
    else:
        raw_dir = get_local_raw_audio_dir(args.project, args.level) / "sfx"
    raw_dir.mkdir(parents=True, exist_ok=True)
    remote_script = SCRIPT_DIR / "colab" / "gen_sfx_tangoflux.py"

    with tempfile.TemporaryDirectory(prefix="colab_sfx_") as tmp_dir:
        cfg_file = Path(tmp_dir) / "sfx_job.json"
        cfg_file.write_text(json.dumps(job_cfg, indent=2), encoding="utf-8")

        with ColabSession(
            args.session,
            gpu=args.gpu,
            mount_drive=not args.no_mount_drive,
            keep=args.keep,
            reuse_existing=args.reuse_session,
        ) as sess:
            sess.upload(cfg_file, "/content/sfx_job.json")
            exec_with_retry(sess, remote_script)

            staged_index: list[dict[str, Any]] = []
            for item in items:
                name = item["name"]
                local_raw = raw_dir / f"{name}.wav"
                sess.download(f"/content/sfx_out/{name}.wav", local_raw)

                if item.get("output"):
                    out_path = Path(item["output"])
                    finish_sfx_clip(
                        local_raw,
                        out_path,
                        max_duration=item.get("max_duration"),
                        trim_silence=bool(item.get("trim_silence", True)),
                        target_lufs=float(item.get("target_lufs", -14.0)),
                        highpass_hz=float(item.get("highpass_hz", 35.0)),
                        lowpass_hz=item.get("lowpass_hz"),
                        fade_in_sec=float(item.get("fade_in_sec", 0.0)),
                        fade_out_sec=float(item.get("fade_out_sec", 0.06)),
                        loop_crossfade=item.get("loop_crossfade"),
                    )
                    dur = probe_audio_duration(out_path)
                    print(f"[sfx] Finished -> {out_path} ({dur:.2f}s)")
                    if is_staged:
                        staged_index.append(
                            {
                                "candidate": str(out_path),
                                "raw": str(local_raw),
                                "output": item.get("canonical_output", str(out_path)),
                                "name": item.get("canonical_name", name),
                                "seed": item.get("seed"),
                                "prompt": item.get("prompt", ""),
                            }
                        )
                    elif args.sync_drive:
                        push_to_drive(
                            local_raw,
                            kind="audio_raw",
                            project=args.project,
                            level=args.level,
                            subdir="sfx",
                            tags=["sfx", "raw", args.backend, name],
                            source_prompt=item["prompt"],
                        )
                        push_to_drive(
                            out_path,
                            kind="audio",
                            project=args.project,
                            level=args.level,
                            tags=["sfx", args.backend, name],
                            source_prompt=item["prompt"],
                        )
            if is_staged and staged_index:
                index_file = Path(items[0]["output"]).parent / "candidates_index.json"
                index_file.write_text(json.dumps({"items": staged_index}, indent=2), encoding="utf-8")
                if args.sync_drive:
                    print(
                        "[sfx] Note: --sync-drive skipped in candidate staging mode. "
                        "Audition candidates first, then run `uv run tools/gen_audio.py promote --sync-drive`.",
                        file=sys.stderr,
                    )
                print(f"[sfx] Candidate index -> {index_file}")
    return 0


def run_master(args: argparse.Namespace) -> int:
    if not args.input.is_file():
        print(f"Error: input audio not found: {args.input}", file=sys.stderr)
        return 2
    if args.mode == "music":
        master_music_loop(
            args.input,
            args.output,
            crossfade_sec=args.crossfade,
            target_lufs=args.target_lufs,
        )
    else:
        finish_sfx_clip(
            args.input,
            args.output,
            max_duration=args.max_duration,
            trim_silence=not args.no_trim,
            target_lufs=args.target_lufs,
            highpass_hz=args.highpass_hz,
            lowpass_hz=args.lowpass_hz,
            fade_in_sec=args.fade_in,
            fade_out_sec=args.fade_out,
            loop_crossfade=args.crossfade if args.loop else None,
        )
    dur = probe_audio_duration(args.output)
    print(f"[master] Wrote {args.output} ({dur:.2f}s)")
    if args.sync_drive:
        subdir = "music" if args.mode == "music" else None
        push_to_drive(
            args.output,
            kind="audio",
            project=args.project,
            level=args.level,
            subdir=subdir,
            tags=[args.mode, "mastered", args.output.stem],
        )
    return 0


def add_common_colab_args(p: argparse.ArgumentParser, default_session: str) -> None:
    p.add_argument("--project", default=DEFAULT_PROJECT)
    p.add_argument("--level", default=DEFAULT_LEVEL)
    p.add_argument("--gpu", default="L4", choices=("T4", "L4", "G4", "A100", "H100"))
    p.add_argument("--session", default=default_session)
    p.add_argument("--reuse-session", action="store_true")
    p.add_argument("--keep", action="store_true")
    p.add_argument("--no-mount-drive", action="store_true")
    p.add_argument("--sync-drive", action="store_true")
    p.add_argument("--dry-run", action="store_true")


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Tier 2 Colab GPU generative music (ACE-Step) & SFX (TangoFlux) pipeline."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_music = sub.add_parser("music", help="Generate & master seamless looping music tracks on Colab.")
    p_music.add_argument("--manifest", type=Path, default=None, help="JSON manifest of track specs.")
    p_music.add_argument("--name", default="track")
    p_music.add_argument("--prompt", default="")
    p_music.add_argument("--output", type=Path, default=None)
    p_music.add_argument("--duration", type=float, default=105.0)
    p_music.add_argument("--crossfade", type=float, default=4.0)
    p_music.add_argument("--seed", type=int, default=42)
    p_music.add_argument("--steps", type=int, default=60)
    p_music.add_argument("--guidance-scale", type=float, default=15.0)
    p_music.add_argument("--backend", choices=("acestep", "musicgen"), default="acestep")
    p_music.add_argument("--model-repo", default=None)
    add_common_colab_args(p_music, "audio-gen")

    p_sfx = sub.add_parser("sfx", help="Batch generate combat/world/UI SFX clips on Colab.")
    p_sfx.add_argument("--manifest", type=Path, default=None, help="JSON manifest of SFX specs.")
    p_sfx.add_argument("--name", default="sfx_clip")
    p_sfx.add_argument("--prompt", default="")
    p_sfx.add_argument("--output", type=Path, default=None)
    p_sfx.add_argument("--duration", type=float, default=2.5)
    p_sfx.add_argument("--seed", type=int, default=101)
    p_sfx.add_argument("--steps", type=int, default=50)
    p_sfx.add_argument("--backend", choices=("tangoflux", "audioldm2"), default="tangoflux")
    p_sfx.add_argument("--model-repo", default=None)
    p_sfx.add_argument(
        "--candidates",
        type=int,
        default=1,
        help="Generate N seed variants per item into --staging-dir for ear auditioning before promoting.",
    )
    p_sfx.add_argument(
        "--staging-dir",
        type=Path,
        default=None,
        help="Directory to write audition candidates (skips assets/audio/ overwrite & Drive sync until promoted).",
    )
    add_common_colab_args(p_sfx, "audio-gen")

    p_master = sub.add_parser("master", help="Locally master/loop an existing raw WAV using ffmpeg.")
    p_master.add_argument("--input", required=True, type=Path)
    p_master.add_argument("--output", required=True, type=Path)
    p_master.add_argument("--mode", choices=("music", "sfx"), default="music")
    p_master.add_argument("--crossfade", type=float, default=4.0)
    p_master.add_argument("--max-duration", type=float, default=None)
    p_master.add_argument("--target-lufs", type=float, default=-16.0)
    p_master.add_argument("--highpass-hz", type=float, default=35.0)
    p_master.add_argument("--lowpass-hz", type=float, default=None)
    p_master.add_argument("--fade-in", type=float, default=0.0)
    p_master.add_argument("--fade-out", type=float, default=0.06)
    p_master.add_argument("--no-trim", action="store_true")
    p_master.add_argument("--loop", action="store_true")
    p_master.add_argument("--project", default=DEFAULT_PROJECT)
    p_master.add_argument("--level", default=DEFAULT_LEVEL)
    p_master.add_argument("--sync-drive", action="store_true")

    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.command == "music":
        return run_music(args)
    if args.command == "sfx":
        return run_sfx(args)
    if args.command == "master":
        return run_master(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
