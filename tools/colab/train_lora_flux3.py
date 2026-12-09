"""Remote Colab script: train a FLUX 3 Image Klein LoRA with ostris/ai-toolkit and save to Drive."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

JOB_PATH = Path("/content/lora_job.json")
AI_TOOLKIT_DIR = Path("/content/ai-toolkit")


def run(cmd: list[str], *, cwd: Path | None = None) -> None:
    print(f"+ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, cwd=str(cwd) if cwd else None, check=True)


def write_ai_toolkit_yaml(cfg: dict, yaml_path: Path, work_output_dir: Path) -> None:
    """Emit an ostris/ai-toolkit compatible YAML config for FLUX 3 Image Klein Base."""
    sample_lines = "\n".join(f'          - "{p}"' for p in cfg["sample_prompts"])
    yaml_text = f"""job: extension
config:
  name: "{cfg['lora_name']}"
  process:
    - type: sd_trainer
      training_folder: "{work_output_dir}"
      device: cuda:0
      trigger_word: "{cfg['trigger']}"
      network:
        type: "lora"
        linear: {cfg['rank']}
        linear_alpha: {cfg['alpha']}
      save:
        dtype: float16
        save_every: {cfg['save_every']}
        max_step_saves_to_keep: 2
      datasets:
        - folder_path: "{cfg['dataset_dir']}"
          caption_ext: "txt"
          caption_dropout_rate: 0.05
          shuffle_tokens: false
          cache_latents_to_disk: true
          resolution: [{cfg['resolution']}]
      train:
        batch_size: 1
        steps: {cfg['steps']}
        gradient_accumulation_steps: 1
        train_unet: true
        train_text_encoder: false
        gradient_checkpointing: true
        noise_scheduler: "flowmatch"
        optimizer: "adamw8bit"
        lr: {cfg['learning_rate']}
        ema_config:
          use_ema: true
          ema_decay: 0.99
        dtype: bf16
      model:
        name_or_path: "{cfg['base_model']}"
        arch: "flux3_klein"
        quantize: true
      sample:
        sampler: "flowmatch"
        sample_every: {cfg['sample_every']}
        width: {cfg['resolution']}
        height: {cfg['resolution']}
        prompts:
{sample_lines}
        neg: ""
        seed: 42
        walk_seed: true
        guidance_scale: 3.5
        sample_steps: 28
"""
    yaml_path.write_text(yaml_text, encoding="utf-8")


def main() -> None:
    if not JOB_PATH.is_file():
        raise FileNotFoundError(f"Missing job config at {JOB_PATH}")

    cfg = json.loads(JOB_PATH.read_text(encoding="utf-8"))
    os.environ["HF_HOME"] = cfg["hf_cache_dir"]
    Path(cfg["hf_cache_dir"]).mkdir(parents=True, exist_ok=True)
    Path(cfg["output_dir"]).mkdir(parents=True, exist_ok=True)

    import torch

    gpu_name = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    vram_gb = (
        round(torch.cuda.get_device_properties(0).total_memory / (1024**3), 1)
        if torch.cuda.is_available()
        else 0.0
    )
    print(f"[lora] Hardware: {gpu_name} ({vram_gb} GB VRAM)", flush=True)
    print(f"[lora] Dataset dir: {cfg['dataset_dir']}", flush=True)
    print(f"[lora] Output dir:  {cfg['output_dir']}", flush=True)
    print(f"[lora] HF cache:    {cfg['hf_cache_dir']}", flush=True)

    work_dir = Path("/content/lora_work")
    work_dir.mkdir(parents=True, exist_ok=True)
    yaml_path = work_dir / f"{cfg['lora_name']}.yaml"
    write_ai_toolkit_yaml(cfg, yaml_path, work_dir)
    print(f"[lora] Wrote ai-toolkit config -> {yaml_path}", flush=True)

    ds_path = Path(cfg["dataset_dir"])
    img_count = (
        len([p for p in ds_path.iterdir() if p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}])
        if ds_path.is_dir()
        else 0
    )
    print(f"[lora] Dataset exists={ds_path.is_dir()}, image_count={img_count}", flush=True)

    if cfg.get("dry_run"):
        print("[lora] Dry-run complete (config generated and Drive paths verified; skipping training).", flush=True)
        print(yaml_path.read_text(encoding="utf-8"), flush=True)
        return

    if img_count == 0:
        raise RuntimeError(
            f"No training images found in {ds_path}. Run `tools/colab_lora.py prep-dataset ... --upload` first."
        )

    if not AI_TOOLKIT_DIR.is_dir():
        run(["git", "clone", "--depth", "1", "https://github.com/ostris/ai-toolkit.git", str(AI_TOOLKIT_DIR)])
        run(["git", "submodule", "update", "--init", "--recursive"], cwd=AI_TOOLKIT_DIR)
        run([sys.executable, "-m", "pip", "install", "-q", "-r", "requirements.txt"], cwd=AI_TOOLKIT_DIR)

    run([sys.executable, "run.py", str(yaml_path)], cwd=AI_TOOLKIT_DIR)

    # Locate the final .safetensors artifact produced by ai-toolkit
    run_out = work_dir / cfg["lora_name"]
    candidates = sorted(run_out.glob("*.safetensors"), key=lambda p: p.stat().st_mtime)
    if not candidates:
        raise RuntimeError(f"Training completed but no .safetensors file was found in {run_out}")

    final_lora = candidates[-1]
    dest_lora = Path(cfg["output_dir"]) / f"{cfg['lora_name']}.safetensors"
    shutil.copy2(final_lora, dest_lora)
    shutil.copy2(yaml_path, Path(cfg["output_dir"]) / f"{cfg['lora_name']}.yaml")

    meta_out = Path(cfg["output_dir"]) / f"{cfg['lora_name']}.json"
    meta_out.write_text(json.dumps({**cfg, "gpu": gpu_name, "source_file": final_lora.name}, indent=2) + "\n")

    samples_src = run_out / "samples"
    if samples_src.is_dir():
        samples_dst = Path(cfg["output_dir"]) / f"{cfg['lora_name']}_samples"
        shutil.copytree(samples_src, samples_dst, dirs_exist_ok=True)

    print(f"[lora] Saved final LoRA -> {dest_lora}", flush=True)


if __name__ == "__main__":
    main()
