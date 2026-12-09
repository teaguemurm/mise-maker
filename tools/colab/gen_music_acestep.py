"""Remote Colab script: generate high-fidelity instrumental dark-fantasy music WAVs (ACE-Step / MusicGen)."""

from __future__ import annotations

import gc
import inspect
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

JOB_PATH = Path("/content/music_job.json")


def run_cmd(cmd: list[str]) -> None:
    print(f"[music] $ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, check=True)


def ensure_acestep() -> None:
    try:
        import acestep  # noqa: F401
        return
    except ImportError:
        pass
    pkgs = [
        "loguru", "soundfile", "scipy", "huggingface_hub",
        "pypinyin", "hangul-romanize", "num2words", "py3langid==0.2.2",
        "cutlet", "fugashi", "unidic-lite", "jaconv", "spacy", "matplotlib", "pydub",
    ]
    run_cmd([sys.executable, "-m", "pip", "install", "-q", *pkgs])
    run_cmd([sys.executable, "-m", "pip", "install", "-q", "--no-deps", "git+https://github.com/ace-step/ACE-Step.git"])


def ensure_musicgen() -> None:
    run_cmd(
        [
            sys.executable,
            "-m",
            "pip",
            "install",
            "-q",
            "-U",
            "transformers",
            "accelerate",
            "scipy",
            "soundfile",
        ]
    )


def generate_with_acestep(cfg: dict, local_out_dir: Path, raw_drive_dir: Path | None) -> None:
    ensure_acestep()
    import numpy as np
    import soundfile as sf
    import torch
    try:
        from py3langid.langid import LanguageIdentifier
        if not hasattr(LanguageIdentifier, "from_pickled_model"):
            import base64, zlib
            @classmethod
            def _from_pickled_model(cls, model_file, norm_probs=True):
                if hasattr(cls, "from_modelstring"):
                    raw = Path(model_file).read_bytes()
                    return cls.from_modelstring(base64.b64encode(zlib.compress(raw)).decode("ascii"), norm_probs=norm_probs)
                return cls(norm_probs=norm_probs)
            LanguageIdentifier.from_pickled_model = _from_pickled_model
    except Exception:
        pass
    from acestep.pipeline_ace_step import ACEStepPipeline

    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    repo_id = cfg.get("model_repo") or "ACE-Step/ACE-Step-v1-3.5B"
    ckpt_dir = Path(cfg["hf_cache_dir"]) / "acestep_v1_3.5b"
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    print(f"[music] Loading ACE-Step ({repo_id}) on {gpu}...", flush=True)

    init_sig = inspect.signature(ACEStepPipeline.__init__).parameters
    init_kwargs: dict = {}
    if "checkpoint_dir" in init_sig:
        init_kwargs["checkpoint_dir"] = str(ckpt_dir)
    if "dtype" in init_sig:
        init_kwargs["dtype"] = "bfloat16" if (torch.cuda.is_available() and torch.cuda.is_bf16_supported()) else "float16"
    if "device_id" in init_sig:
        init_kwargs["device_id"] = 0
    if "torch_compile" in init_sig:
        init_kwargs["torch_compile"] = False
    if "cpu_offload" in init_sig:
        init_kwargs["cpu_offload"] = not (torch.cuda.is_available() and torch.cuda.get_device_properties(0).total_memory > 20 * 1024**3)
    if "overlapped_decode" in init_sig:
        init_kwargs["overlapped_decode"] = True
    if torch.cuda.is_available() and torch.cuda.get_device_capability(0)[0] < 8:
        # Avoid cuDNN 9 conv2d engine errors on Turing (T4) long-sequence DCAE decodes
        torch.backends.cudnn.enabled = False

    if hasattr(ACEStepPipeline, "from_pretrained") and "checkpoint_dir" not in init_sig:
        pipe = ACEStepPipeline.from_pretrained(repo_id)
    else:
        pipe = ACEStepPipeline(**init_kwargs)
        if hasattr(pipe, "load_checkpoint"):
            pipe.load_checkpoint(str(ckpt_dir))

    call_sig = inspect.signature(pipe.__call__).parameters
    print(f"[music] ACEStepPipeline.__call__ params: {sorted(call_sig.keys())}", flush=True)

    for idx, item in enumerate(cfg["items"], start=1):
        name = item["name"]
        prompt = item["prompt"]
        duration = float(item.get("duration", 105.0))
        seed = int(item.get("seed", 42))
        steps = int(item.get("steps", cfg.get("steps", 60)))
        guidance = float(item.get("guidance_scale", cfg.get("guidance_scale", 15.0)))
        lyrics = item.get("lyrics", "[Instrumental]")

        out_wav = local_out_dir / f"{name}.wav"
        if out_wav.is_file() and out_wav.stat().st_size > 16384:
            print(f"[music] ({idx}/{len(cfg['items'])}) Skipping existing {out_wav.name}", flush=True)
            continue
        print(
            f"[music] ({idx}/{len(cfg['items'])}) Generating {name} "
            f"(dur={duration:.0f}s, steps={steps}, seed={seed})...",
            flush=True,
        )

        kwargs: dict = {}
        if "prompt" in call_sig:
            kwargs["prompt"] = prompt
        if "lyrics" in call_sig:
            kwargs["lyrics"] = lyrics
        if "audio_duration" in call_sig:
            kwargs["audio_duration"] = duration
        if "infer_step" in call_sig:
            kwargs["infer_step"] = steps
        elif "num_inference_steps" in call_sig:
            kwargs["num_inference_steps"] = steps
        if "guidance_scale" in call_sig:
            kwargs["guidance_scale"] = guidance
        if "scheduler_type" in call_sig:
            kwargs["scheduler_type"] = "euler"
        if "cfg_type" in call_sig:
            kwargs["cfg_type"] = "apg"
        if "omega_scale" in call_sig:
            kwargs["omega_scale"] = 10.0
        if "manual_seeds" in call_sig:
            kwargs["manual_seeds"] = [seed]
        elif "seed" in call_sig:
            kwargs["seed"] = seed
        if "save_path" in call_sig:
            kwargs["save_path"] = str(out_wav)
        if "format" in call_sig:
            kwargs["format"] = "wav"

        result = pipe(**kwargs)

        if not out_wav.is_file():
            # Handle return values (list of saved paths or audio array/tensor)
            saved_path = None
            if isinstance(result, (list, tuple)):
                for elem in result:
                    if isinstance(elem, (str, Path)) and Path(elem).is_file():
                        saved_path = Path(elem)
                        break
            elif isinstance(result, (str, Path)) and Path(result).is_file():
                saved_path = Path(result)

            if saved_path is not None and saved_path.resolve() != out_wav.resolve():
                shutil.copy2(saved_path, out_wav)
            elif not out_wav.is_file():
                arr = result[0] if isinstance(result, (list, tuple)) else result
                if hasattr(arr, "detach"):
                    arr = arr.detach().cpu().float().numpy()
                arr = np.asarray(arr, dtype=np.float32)
                if arr.ndim == 2 and arr.shape[0] <= 2 and arr.shape[1] > 2:
                    arr = arr.T
                sr = int(getattr(pipe, "sample_rate", 48000))
                sf.write(str(out_wav), arr, sr, subtype="PCM_16")

        if not out_wav.is_file():
            raise RuntimeError(f"ACE-Step did not produce expected WAV: {out_wav}")

        info = sf.info(str(out_wav))
        print(
            f"[music] Saved {out_wav.name}: {info.duration:.2f}s, {info.samplerate}Hz, ch={info.channels}",
            flush=True,
        )
        if raw_drive_dir is not None:
            raw_drive_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(out_wav, raw_drive_dir / out_wav.name)
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


def generate_with_musicgen(cfg: dict, local_out_dir: Path, raw_drive_dir: Path | None) -> None:
    ensure_musicgen()
    import numpy as np
    import soundfile as sf
    import torch
    from transformers import AutoProcessor, MusicgenForConditionalGeneration

    repo_id = cfg.get("model_repo") or "facebook/musicgen-stereo-large"
    print(f"[music] Loading MusicGen fallback ({repo_id})...", flush=True)
    processor = AutoProcessor.from_pretrained(repo_id)
    model = MusicgenForConditionalGeneration.from_pretrained(repo_id, torch_dtype=torch.float16).to("cuda")
    sr = int(model.config.audio_encoder.sampling_rate)

    for idx, item in enumerate(cfg["items"], start=1):
        name = item["name"]
        seed = int(item.get("seed", 42))
        duration = min(float(item.get("duration", 30.0)), 30.0)
        max_new_tokens = int(round(duration * 50.0))
        torch.manual_seed(seed)
        print(f"[music] ({idx}/{len(cfg['items'])}) MusicGen {name} (dur={duration:.0f}s, seed={seed})...", flush=True)
        inputs = processor(text=[item["prompt"]], padding=True, return_tensors="pt").to("cuda")
        audio_values = model.generate(**inputs, max_new_tokens=max_new_tokens, do_sample=True, guidance_scale=3.2)
        arr = audio_values[0].detach().cpu().float().numpy()
        if arr.ndim == 2 and arr.shape[0] <= 2 and arr.shape[1] > 2:
            arr = arr.T
        arr = np.clip(arr, -1.0, 1.0)
        out_wav = local_out_dir / f"{name}.wav"
        sf.write(str(out_wav), arr, sr, subtype="PCM_16")
        if raw_drive_dir is not None:
            raw_drive_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(out_wav, raw_drive_dir / out_wav.name)
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


def main() -> None:
    cfg = json.loads(JOB_PATH.read_text(encoding="utf-8"))
    os.environ["HF_HOME"] = cfg["hf_cache_dir"]
    Path(cfg["hf_cache_dir"]).mkdir(parents=True, exist_ok=True)

    local_out_dir = Path("/content/music_out")
    local_out_dir.mkdir(parents=True, exist_ok=True)
    raw_drive_dir = Path(cfg["raw_drive_dir"]) if cfg.get("raw_drive_dir") else None

    backend = cfg.get("backend", "acestep")
    if backend == "musicgen":
        generate_with_musicgen(cfg, local_out_dir, raw_drive_dir)
    else:
        generate_with_acestep(cfg, local_out_dir, raw_drive_dir)
    print("[music] All tracks generated successfully.", flush=True)


if __name__ == "__main__":
    main()
