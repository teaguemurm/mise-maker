"""Remote Colab script: batch generate high-res 44.1kHz stereo SFX WAVs (TangoFlux / AudioLDM2)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

JOB_PATH = Path("/content/sfx_job.json")


def run_cmd(cmd: list[str]) -> None:
    print(f"[sfx] $ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, check=True)


def ensure_tangoflux() -> None:
    try:
        import tangoflux  # noqa: F401
        return
    except ImportError:
        pass
    run_cmd([sys.executable, "-m", "pip", "install", "-q", "soundfile", "scipy", "torchaudio"])
    run_cmd([sys.executable, "-m", "pip", "install", "-q", "--no-deps", "git+https://github.com/declare-lab/TangoFlux.git"])


def ensure_audioldm2() -> None:
    run_cmd(
        [
            sys.executable,
            "-m",
            "pip",
            "install",
            "-q",
            "-U",
            "diffusers",
            "transformers",
            "accelerate",
            "scipy",
            "soundfile",
        ]
    )


def save_audio_array(arr, sample_rate: int, out_wav: Path) -> None:
    import numpy as np
    import soundfile as sf

    if hasattr(arr, "detach"):
        arr = arr.detach().cpu().float().numpy()
    arr = np.asarray(arr, dtype=np.float32)
    if arr.ndim == 3:
        arr = arr[0]
    if arr.ndim == 2 and arr.shape[0] <= 2 and arr.shape[1] > 2:
        arr = arr.T
    peak = float(np.max(np.abs(arr))) if arr.size > 0 else 0.0
    if peak > 1.0:
        arr = arr / peak * 0.98
    sf.write(str(out_wav), arr, sample_rate, subtype="PCM_16")


def generate_with_tangoflux(cfg: dict, local_out_dir: Path, raw_drive_dir: Path | None) -> None:
    ensure_tangoflux()
    import soundfile as sf
    import torch
    from tangoflux import TangoFluxInference

    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    if torch.cuda.is_available() and torch.cuda.get_device_capability(0)[0] < 8:
        torch.backends.cudnn.enabled = False
    repo_id = cfg.get("model_repo") or "declare-lab/TangoFlux"
    print(f"[sfx] Loading TangoFlux ({repo_id}) on {gpu}...", flush=True)
    model = TangoFluxInference(name=repo_id)

    default_steps = int(cfg.get("steps", 50))
    for idx, item in enumerate(cfg["items"], start=1):
        name = item["name"]
        out_wav = local_out_dir / f"{name}.wav"
        if out_wav.is_file() and out_wav.stat().st_size > 2048:
            print(f"[sfx] ({idx}/{len(cfg['items'])}) Skipping existing {out_wav.name}", flush=True)
            continue
        prompt = item["prompt"]
        duration = float(item.get("duration", 2.5))
        steps = int(item.get("steps", default_steps))
        seed = int(item.get("seed", 100 + idx))

        torch.manual_seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)

        print(
            f"[sfx] ({idx}/{len(cfg['items'])}) Generating {name} "
            f"(dur={duration:.1f}s, steps={steps}, seed={seed})...",
            flush=True,
        )
        audio = model.generate(prompt, steps=steps, duration=duration)
        out_wav = local_out_dir / f"{name}.wav"
        save_audio_array(audio, 44100, out_wav)
        info = sf.info(str(out_wav))
        print(
            f"[sfx] Saved {out_wav.name}: {info.duration:.2f}s, {info.samplerate}Hz, ch={info.channels}",
            flush=True,
        )
        if raw_drive_dir is not None:
            raw_drive_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(out_wav, raw_drive_dir / out_wav.name)


def generate_with_audioldm2(cfg: dict, local_out_dir: Path, raw_drive_dir: Path | None) -> None:
    ensure_audioldm2()
    import torch
    from diffusers import AudioLDM2Pipeline

    repo_id = cfg.get("model_repo") or "cvssp/audioldm2-large"
    print(f"[sfx] Loading AudioLDM2 fallback ({repo_id})...", flush=True)
    pipe = AudioLDM2Pipeline.from_pretrained(repo_id, torch_dtype=torch.float16).to("cuda")
    default_steps = int(cfg.get("steps", 120))

    for idx, item in enumerate(cfg["items"], start=1):
        name = item["name"]
        duration = float(item.get("duration", 2.5))
        steps = int(item.get("steps", default_steps))
        seed = int(item.get("seed", 100 + idx))
        gen = torch.Generator(device="cuda").manual_seed(seed)
        print(f"[sfx] ({idx}/{len(cfg['items'])}) AudioLDM2 {name} (dur={duration:.1f}s)...", flush=True)
        audio = pipe(
            item["prompt"],
            negative_prompt="low quality, music, singing, speech, humming",
            num_inference_steps=steps,
            audio_length_in_s=duration,
            generator=gen,
        ).audios[0]
        out_wav = local_out_dir / f"{name}.wav"
        save_audio_array(audio, 16000, out_wav)
        if raw_drive_dir is not None:
            raw_drive_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(out_wav, raw_drive_dir / out_wav.name)


def main() -> None:
    cfg = json.loads(JOB_PATH.read_text(encoding="utf-8"))
    os.environ["HF_HOME"] = cfg["hf_cache_dir"]
    Path(cfg["hf_cache_dir"]).mkdir(parents=True, exist_ok=True)

    local_out_dir = Path("/content/sfx_out")
    local_out_dir.mkdir(parents=True, exist_ok=True)
    raw_drive_dir = Path(cfg["raw_drive_dir"]) if cfg.get("raw_drive_dir") else None

    backend = cfg.get("backend", "tangoflux")
    if backend == "audioldm2":
        generate_with_audioldm2(cfg, local_out_dir, raw_drive_dir)
    else:
        generate_with_tangoflux(cfg, local_out_dir, raw_drive_dir)
    print("[sfx] All SFX clips generated successfully.", flush=True)


if __name__ == "__main__":
    main()
