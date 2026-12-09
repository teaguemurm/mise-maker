"""Remote Colab script: batch generate high-res raw textures (+ optional LoRAs & alpha cutout) into Drive."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

JOB_PATH = Path("/content/tex_job.json")


def ensure_deps(need_cutout: bool) -> None:
    pkgs = ["diffusers", "transformers", "accelerate", "safetensors", "peft", "sentencepiece", "pillow"]
    if need_cutout:
        pkgs.extend(["rembg", "onnxruntime"])
    subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-U", *pkgs], check=True)


def main() -> None:
    cfg = json.loads(JOB_PATH.read_text(encoding="utf-8"))
    os.environ["HF_HOME"] = cfg["hf_cache_dir"]
    Path(cfg["hf_cache_dir"]).mkdir(parents=True, exist_ok=True)

    raw_drive_dir = Path(cfg["raw_drive_dir"])
    raw_drive_dir.mkdir(parents=True, exist_ok=True)
    local_out_dir = Path("/content/tex_out")
    local_out_dir.mkdir(parents=True, exist_ok=True)

    ensure_deps(bool(cfg.get("cutout")))

    import torch
    from diffusers import DiffusionPipeline

    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    total_gb = (
        torch.cuda.get_device_properties(0).total_memory / (1024**3)
        if torch.cuda.is_available()
        else 0.0
    )
    major_cc = torch.cuda.get_device_capability(0)[0] if torch.cuda.is_available() else 0
    dtype = torch.bfloat16 if major_cc >= 8 else torch.float16
    repo = str(cfg["model_repo"])
    print(f"[tex-batch] Loading {repo} on {gpu} ({total_gb:.1f}GB, cc={major_cc}, {dtype})...", flush=True)

    load_kwargs = {"torch_dtype": dtype}
    if dtype == torch.float16 and "sdxl" in repo.lower() or "stable-diffusion-xl" in repo.lower():
        load_kwargs["variant"] = "fp16"
        load_kwargs["use_safetensors"] = True
    try:
        pipe = DiffusionPipeline.from_pretrained(repo, **load_kwargs)
    except Exception:
        load_kwargs.pop("variant", None)
        pipe = DiffusionPipeline.from_pretrained(repo, **load_kwargs)

    is_flux = "flux" in repo.lower()
    if torch.cuda.is_available() and is_flux and total_gb < 20.0 and hasattr(pipe, "enable_model_cpu_offload"):
        pipe.enable_model_cpu_offload()
    else:
        pipe.to("cuda")

    adapter_names: list[str] = []
    adapter_weights: list[float] = []
    for idx, lora in enumerate(cfg.get("loras") or []):
        lpath = Path(lora["path"])
        if not lpath.is_file():
            if lora.get("optional"):
                print(f"[tex-batch] Skipping optional missing LoRA: {lpath}", flush=True)
                continue
            raise FileNotFoundError(f"Required LoRA not found on Drive: {lpath}")
        aname = f"lora_{idx}"
        pipe.load_lora_weights(str(lpath.parent), weight_name=lpath.name, adapter_name=aname)
        adapter_names.append(aname)
        adapter_weights.append(float(lora.get("scale", 1.0)))

    if adapter_names:
        pipe.set_adapters(adapter_names, adapter_weights=adapter_weights)
        print(f"[tex-batch] Active LoRAs: {list(zip(adapter_names, adapter_weights))}", flush=True)

    rembg_remove = None
    if cfg.get("cutout"):
        from rembg import remove as rembg_remove  # type: ignore[assignment]

    gen_size = int(cfg.get("gen_size", 512))
    steps = int(cfg.get("steps", 16))

    for idx, item in enumerate(cfg["items"], start=1):
        stem = item["name"]
        seed = int(item.get("seed", 42))
        gen = torch.Generator(device="cuda").manual_seed(seed)
        print(f"[tex-batch] ({idx}/{len(cfg['items'])}) Generating {stem} (seed={seed})...", flush=True)
        img = pipe(
            prompt=item["prompt"],
            width=gen_size,
            height=gen_size,
            num_inference_steps=steps,
            generator=gen,
        ).images[0]

        if rembg_remove is not None:
            img = rembg_remove(img)

        local_raw = local_out_dir / f"{stem}_raw.png"
        img.save(local_raw)
        shutil.copy2(local_raw, raw_drive_dir / f"{stem}_raw.png")
        print(f"[tex-batch] Archived raw -> {raw_drive_dir / (stem + '_raw.png')}", flush=True)


if __name__ == "__main__":
    main()
