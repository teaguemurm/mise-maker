#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Prepare high-res LoRA datasets and launch Composable Style/Setting LoRA training on Colab."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from colab_session import ColabSession, discover_hf_token  # noqa: E402
from pipeline_config import (  # noqa: E402
    COLAB_HF_CACHE_DIR,
    DEFAULT_LEVEL,
    DEFAULT_MODEL_FAMILY,
    DEFAULT_PROJECT,
    DRIVE_MOUNT_ROOT,
    get_local_lora_dir,
    resolve_asset_drive_segments,
)

FLUX3_BASE_REPO = "black-forest-labs/flux-3-image-klein-base"
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}


def prepare_dataset_directory(
    source_dir: Path,
    *,
    trigger: str,
    min_size: int = 512,
    allow_small: bool = False,
    style_hint: str = "flat orthographic game texture albedo, even diffuse lighting, matte surface, no perspective",
) -> dict[str, Any]:
    """Validate training images and generate/normalize sidecar .txt captions with trigger prefix."""
    if not source_dir.is_dir():
        raise FileNotFoundError(f"Dataset directory not found: {source_dir}")

    images = sorted(p for p in source_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTENSIONS)
    if not images:
        raise ValueError(f"No images found in {source_dir}")

    skipped_small: list[str] = []
    valid_items: list[dict[str, Any]] = []
    for img_path in images:
        with Image.open(img_path) as im:
            w, h = im.size
        if min(w, h) < min_size and not allow_small:
            skipped_small.append(f"{img_path.name} ({w}x{h})")
            continue

        cap_path = img_path.with_suffix(".txt")
        if cap_path.is_file():
            existing = cap_path.read_text(encoding="utf-8").strip()
            if trigger.lower() not in existing.lower():
                caption = f"{trigger}, {existing}" if existing else f"{trigger}, {style_hint}"
                cap_path.write_text(caption + "\n", encoding="utf-8")
            else:
                caption = existing
        else:
            subject = img_path.stem.replace("_raw", "").replace("_", " ").replace("-", " ").strip()
            caption = f"{trigger}, {subject}, {style_hint}"
            cap_path.write_text(caption + "\n", encoding="utf-8")

        valid_items.append({"image": img_path.name, "width": w, "height": h, "caption": caption})

    if skipped_small:
        raise ValueError(
            f"Found {len(skipped_small)} image(s) smaller than {min_size}px: {', '.join(skipped_small[:5])}. "
            "Option A requires clean high-res (>=512px) raw renders (pass --allow-small only to override)."
        )

    manifest = {
        "trigger": trigger,
        "count": len(valid_items),
        "min_size": min_size,
        "items": valid_items,
    }
    (source_dir / "dataset_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def build_training_job_config(
    *,
    lora_name: str,
    scope: str,
    trigger: str,
    dataset_drive_path: str,
    output_drive_dir: str,
    base_model: str = FLUX3_BASE_REPO,
    rank: int = 16,
    steps: int = 1000,
    lr: float = 1e-4,
    resolution: int = 512,
    save_every: int = 250,
    sample_every: int = 250,
    project: str = DEFAULT_PROJECT,
    level: str = DEFAULT_LEVEL,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Build the JSON payload consumed by tools/colab/train_lora_flux3.py."""
    return {
        "lora_name": lora_name,
        "scope": scope,
        "trigger": trigger,
        "project": project,
        "level": level,
        "base_model": base_model,
        "dataset_dir": dataset_drive_path,
        "output_dir": output_drive_dir,
        "hf_cache_dir": COLAB_HF_CACHE_DIR,
        "rank": rank,
        "alpha": rank,
        "steps": steps,
        "learning_rate": lr,
        "resolution": resolution,
        "save_every": save_every,
        "sample_every": sample_every,
        "dry_run": dry_run,
        "sample_prompts": [
            f"{trigger}, weathered dark grey stone brick dungeon wall, flat orthographic albedo, even diffuse lighting",
            f"{trigger}, riveted rusted iron reinforcement band, flat orthographic albedo, matte surface",
            f"{trigger}, ancient carved oak plank wood texture, flat orthographic albedo, even diffuse lighting",
        ],
    }


def cmd_prep_dataset(args: argparse.Namespace) -> int:
    manifest = prepare_dataset_directory(
        args.source_dir,
        trigger=args.trigger,
        min_size=args.min_size,
        allow_small=args.allow_small,
    )
    print(f"Prepared {manifest['count']} high-res training image(s) with trigger '{args.trigger}' in {args.source_dir}")

    if args.upload:
        kind = "dataset_style" if args.scope == "style" else "dataset_setting"
        subdir = args.dataset_name if args.scope == "style" else args.subdir
        sync_cmd = [
            sys.executable,
            str(SCRIPT_DIR / "drive_sync.py"),
            "push",
            str(args.source_dir),
            "--kind",
            kind,
            "--project",
            args.project,
            "--level",
            args.level,
            "--tier",
            "dataset",
        ]
        if subdir:
            sync_cmd.extend(["--subdir", subdir])
        if args.dry_run:
            sync_cmd.append("--dry-run")
        subprocess.run(sync_cmd, check=True)
    return 0


def cmd_train(args: argparse.Namespace) -> int:
    if args.scope == "style":
        ds_segs = resolve_asset_drive_segments("dataset_style", subdir=args.dataset_name)
        out_segs = resolve_asset_drive_segments("lora_style", model_family=args.model_family)
        local_lora_dest = get_local_lora_dir() / "styles" / args.model_family / f"{args.name}.safetensors"
    else:
        ds_segs = resolve_asset_drive_segments("dataset_setting", project=args.project, level=args.level, subdir=args.dataset_name)
        out_segs = resolve_asset_drive_segments("lora_setting", project=args.project, level=args.level)
        local_lora_dest = get_local_lora_dir() / "settings" / args.project / args.level / f"{args.name}.safetensors"

    dataset_drive_path = f"{DRIVE_MOUNT_ROOT}/{'/'.join(ds_segs)}"
    output_drive_dir = f"{DRIVE_MOUNT_ROOT}/{'/'.join(out_segs)}"

    job_cfg = build_training_job_config(
        lora_name=args.name,
        scope=args.scope,
        trigger=args.trigger,
        dataset_drive_path=dataset_drive_path,
        output_drive_dir=output_drive_dir,
        base_model=args.base_model,
        rank=args.rank,
        steps=args.steps,
        lr=args.lr,
        resolution=args.resolution,
        save_every=args.save_every,
        sample_every=args.sample_every,
        project=args.project,
        level=args.level,
        dry_run=args.dry_run,
    )

    if args.local_dry_run:
        print(json.dumps(job_cfg, indent=2))
        return 0

    if not args.dry_run and not discover_hf_token():
        print(
            "Warning: HF_TOKEN not found in env or ~/.cache/huggingface/token. "
            f"{args.base_model} is a gated Hugging Face model and may require HF_TOKEN.",
            file=sys.stderr,
        )

    remote_script = SCRIPT_DIR / "colab" / "train_lora_flux3.py"
    with tempfile.TemporaryDirectory(prefix="colab_lora_") as tmp_dir:
        cfg_file = Path(tmp_dir) / "lora_job.json"
        cfg_file.write_text(json.dumps(job_cfg, indent=2), encoding="utf-8")

        with ColabSession(
            args.session,
            gpu=args.gpu,
            high_mem=(args.gpu == "A100"),
            mount_drive=True,
            keep=args.keep,
            reuse_existing=args.reuse_session,
        ) as sess:
            sess.upload(cfg_file, "/content/lora_job.json")
            sess.exec_file(remote_script, timeout=0.0, include_hf_token=True)
            if not args.dry_run:
                remote_lora = f"{output_drive_dir}/{args.name}.safetensors"
                sess.download(remote_lora, local_lora_dest)
                print(f"Downloaded trained LoRA to {local_lora_dest}")

    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Prepare high-res datasets and train Composable Style/Setting LoRAs on Colab."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_prep = sub.add_parser("prep-dataset", help="Validate >=512px images, build captions, and optionally upload to Drive.")
    p_prep.add_argument("source_dir", type=Path, help="Local directory containing high-res raw textures.")
    p_prep.add_argument("--scope", choices=("style", "setting"), required=True)
    p_prep.add_argument("--trigger", required=True, help="Trigger token (e.g. 'dd_albedo' or 'sunkennave').")
    p_prep.add_argument("--dataset-name", default=None, help="Subfolder name (required for style scope, e.g. 'retro-albedo-v1').")
    p_prep.add_argument("--subdir", default=None)
    p_prep.add_argument("--project", default=DEFAULT_PROJECT)
    p_prep.add_argument("--level", default=DEFAULT_LEVEL)
    p_prep.add_argument("--min-size", type=int, default=512)
    p_prep.add_argument("--allow-small", action="store_true", help="Override >=512px guard (not recommended).")
    p_prep.add_argument("--upload", action="store_true", help="Upload prepared dataset to My Drive/Assets/datasets/.")
    p_prep.add_argument("--dry-run", action="store_true")
    p_prep.set_defaults(func=cmd_prep_dataset)

    p_train = sub.add_parser("train", help="Run FLUX 3 Klein LoRA training on a Colab GPU via ai-toolkit.")
    p_train.add_argument("--name", required=True, help="LoRA output stem (e.g. 'style_retro_albedo_v1' or 'setting_sunken_nave_v1').")
    p_train.add_argument("--scope", choices=("style", "setting"), required=True)
    p_train.add_argument("--trigger", required=True, help="Trigger word used in captions.")
    p_train.add_argument("--dataset-name", default=None, help="Dataset subfolder inside Drive datasets/.")
    p_train.add_argument("--project", default=DEFAULT_PROJECT)
    p_train.add_argument("--level", default=DEFAULT_LEVEL)
    p_train.add_argument("--model-family", default=DEFAULT_MODEL_FAMILY)
    p_train.add_argument("--base-model", default=FLUX3_BASE_REPO)
    p_train.add_argument("--rank", type=int, default=16)
    p_train.add_argument("--steps", type=int, default=1000)
    p_train.add_argument("--lr", type=float, default=1e-4)
    p_train.add_argument("--resolution", type=int, default=512)
    p_train.add_argument("--save-every", type=int, default=250)
    p_train.add_argument("--sample-every", type=int, default=250)
    p_train.add_argument("--gpu", default="A100", choices=("T4", "L4", "G4", "A100", "H100"))
    p_train.add_argument("--session", default="lora-trainer")
    p_train.add_argument("--reuse-session", action="store_true")
    p_train.add_argument("--keep", action="store_true")
    p_train.add_argument("--dry-run", action="store_true", help="Validate Colab environment, Drive paths, and ai-toolkit config without training.")
    p_train.add_argument("--local-dry-run", action="store_true", help="Print the job JSON locally without spinning up Colab.")
    p_train.set_defaults(func=cmd_train)

    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    if args.command == "prep-dataset" and args.scope == "style" and not args.dataset_name:
        parser.error("--dataset-name is required when --scope style is used.")
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
