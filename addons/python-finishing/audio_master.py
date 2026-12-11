#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["soundfile"]
# ///
"""Pure local ffmpeg + soundfile audio mastering, seamless looping, and Ogg Vorbis encoding."""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def find_ffmpeg() -> str:
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    raise RuntimeError("Could not find `ffmpeg` on PATH. Install it (e.g. `brew install ffmpeg` or `apt install ffmpeg`).")


def find_ffprobe() -> str:
    exe = shutil.which("ffprobe")
    if exe:
        return exe
    raise RuntimeError("Could not find `ffprobe` on PATH. Install it (e.g. `brew install ffmpeg` or `apt install ffmpeg`).")


def probe_audio_peak_db(path: Path) -> float:
    """Measure peak amplitude (dBFS) using ffmpeg volumedetect (returns -91.0 for pure silence)."""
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

    pre = "highpass=f=28"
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
            f"[audio] WARNING: {output_path.name} is effectively silent (peak={peak_db:.1f} dB) — do not promote!",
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
