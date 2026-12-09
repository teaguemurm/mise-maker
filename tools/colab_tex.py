#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Tier 2 Colab batch/cloud texture generator with optional LoRAs, cutouts, and Drive archival."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from colab_session import ColabSession  # noqa: E402
from pipeline_config import (  # noqa: E402
    COLAB_HF_CACHE_DIR,
    DEFAULT_LEVEL,
    DEFAULT_PROJECT,
    DRIVE_MOUNT_ROOT,
    get_local_raw_dir,
    load_setting_preset,
    parse_lora_spec,
    resolve_asset_drive_segments,
)
from pixelize import pixelize_image  # noqa: E402


def resolve_remote_loras(
    lora_specs: list[str],
    setting: str | None,
    project: str,
    level: str,
) -> tuple[list[dict], list[str]]:
    """Map LoRA names/specs to their Google Drive paths inside /content/drive/MyDrive/Assets/loras/."""
    remote_loras: list[dict] = []
    triggers: list[str] = []

    if setting:
        preset = load_setting_preset(setting)
        if preset.style_lora and preset.style_scale > 0:
            remote_loras.append(
                {
                    "path": f"{DRIVE_MOUNT_ROOT}/loras/styles/{preset.model_family}/{preset.style_lora}",
                    "scale": preset.style_scale,
                    "optional": True,
                }
            )
            if preset.style_trigger:
                triggers.append(preset.style_trigger)
        if preset.setting_lora and preset.setting_scale > 0:
            remote_loras.append(
                {
                    "path": f"{DRIVE_MOUNT_ROOT}/loras/settings/{preset.project}/{preset.level}/{preset.setting_lora}",
                    "scale": preset.setting_scale,
                    "optional": True,
                }
            )
            if preset.setting_trigger:
                triggers.append(preset.setting_trigger)

    for raw_spec in lora_specs:
        name, scale = parse_lora_spec(raw_spec)
        if name.startswith("/content/"):
            rpath = name
        else:
            rpath = f"{DRIVE_MOUNT_ROOT}/loras/settings/{project}/{level}/{Path(name).name}"
        remote_loras.append({"path": rpath, "scale": scale, "optional": False})

    return remote_loras, triggers


def run_batch_items(args: argparse.Namespace, items: list[dict]) -> int:
    raw_segs = resolve_asset_drive_segments("texture_raw", project=args.project, level=args.level)
    remote_loras, triggers = resolve_remote_loras(args.lora or [], args.setting, args.project, args.level)

    prepared_items: list[dict] = []
    for item in items:
        prompt = item["prompt"]
        missing = [t for t in triggers if t.lower() not in prompt.lower()]
        if missing:
            prompt = f"{', '.join(missing)}, {prompt}"
        prepared_items.append({**item, "prompt": prompt})

    job_cfg = {
        "model_repo": args.model_repo,
        "project": args.project,
        "level": args.level,
        "gen_size": args.gen_size,
        "steps": args.steps,
        "cutout": args.cutout,
        "loras": remote_loras,
        "hf_cache_dir": COLAB_HF_CACHE_DIR,
        "raw_drive_dir": f"{DRIVE_MOUNT_ROOT}/{'/'.join(raw_segs)}",
        "items": prepared_items,
    }

    if args.dry_run:
        print(json.dumps(job_cfg, indent=2))
        return 0

    remote_script = SCRIPT_DIR / "colab" / "gen_tex_batch.py"
    local_raw_dir = get_local_raw_dir(args.project, args.level)
    local_raw_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="colab_tex_") as tmp_dir:
        cfg_file = Path(tmp_dir) / "tex_job.json"
        cfg_file.write_text(json.dumps(job_cfg, indent=2), encoding="utf-8")

        with ColabSession(
            args.session,
            gpu=args.gpu,
            mount_drive=not args.no_mount_drive,
            keep=args.keep,
            reuse_existing=args.reuse_session,
        ) as sess:
            sess.upload(cfg_file, "/content/tex_job.json")
            sess.exec_file(remote_script, timeout=0.0, include_hf_token=True)

            for item in prepared_items:
                stem = item["name"]
                remote_raw = f"/content/tex_out/{stem}_raw.png"
                local_raw = local_raw_dir / f"{stem}_raw.png"
                sess.download(remote_raw, local_raw)

                out_path = Path(item["output"])
                info = pixelize_image(
                    input_path=local_raw,
                    output_path=out_path,
                    size=int(item.get("size", args.size)),
                    colors=int(item.get("colors", args.colors)),
                    palette_path=Path(item["palette"]) if item.get("palette") else args.palette,
                    dither=item.get("dither", args.dither),
                )
                print(
                    f"Finished {out_path} ({info['mode']}, {info['colors']} colors) "
                    f"[raw -> {local_raw}]"
                )
                if not args.no_sync:
                    if args.no_mount_drive:
                        subprocess.run(
                            [
                                sys.executable,
                                str(SCRIPT_DIR / "drive_sync.py"),
                                "push",
                                str(local_raw),
                                "--kind",
                                "texture_raw",
                                "--project",
                                args.project,
                                "--level",
                                args.level,
                                "--tier",
                                "tier2-colab",
                                "--model",
                                args.model_repo,
                                "--prompt",
                                item["prompt"],
                                "--force",
                                *(["--seed", str(item["seed"])] if item.get("seed") is not None else []),
                            ],
                            check=False,
                        )
                    subprocess.run(
                        [
                            sys.executable,
                            str(SCRIPT_DIR / "drive_sync.py"),
                            "push",
                            str(out_path),
                            "--kind",
                            "texture_finished",
                            "--project",
                            args.project,
                            "--level",
                            args.level,
                            "--tier",
                            "tier2-colab",
                            "--model",
                            args.model_repo,
                            "--prompt",
                            item["prompt"],
                            "--force",
                            *(["--seed", str(item["seed"])] if item.get("seed") is not None else []),
                        ],
                        check=False,
                    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Tier 2 Colab cloud texture generator (single or batch manifest).")
    sub = parser.add_subparsers(dest="command", required=True)

    def add_common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--project", default=DEFAULT_PROJECT)
        p.add_argument("--level", default=DEFAULT_LEVEL)
        p.add_argument("--setting", default=None)
        p.add_argument("--lora", action="append", default=[])
        p.add_argument("--model-repo", default="black-forest-labs/FLUX.2-klein-4B")
        p.add_argument("--gen-size", type=int, default=512)
        p.add_argument("--steps", type=int, default=16)
        p.add_argument("--size", type=int, default=64)
        p.add_argument("--colors", type=int, default=16)
        p.add_argument("--palette", type=Path, default=None)
        p.add_argument("--dither", choices=("none", "floyd", "bayer"), default="none")
        p.add_argument("--cutout", action="store_true", help="Run rembg/BiRefNet background removal on raw outputs.")
        p.add_argument("--gpu", default="L4", choices=("T4", "L4", "A100", "H100"))
        p.add_argument("--session", default="tex-batch")
        p.add_argument("--reuse-session", action="store_true")
        p.add_argument("--keep", action="store_true")
        p.add_argument("--no-mount-drive", action="store_true", help="Skip colab drivemount and sync raw/finished via local drive_sync.py.")
        p.add_argument("--no-sync", action="store_true")
        p.add_argument("--dry-run", action="store_true")

    p_single = sub.add_parser("single", help="Generate one texture (or multi-seed sweep) on Colab.")
    p_single.add_argument("--prompt", required=True)
    p_single.add_argument("--output", required=True, type=Path)
    p_single.add_argument("--seed", type=int, default=42)
    add_common(p_single)

    p_batch = sub.add_parser("batch", help="Generate a batch of textures from a JSON manifest in one Colab session.")
    p_batch.add_argument("--manifest", required=True, type=Path, help="JSON list of {name, prompt, output, seed?}.")
    add_common(p_batch)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command == "single":
        items = [{"name": args.output.stem, "prompt": args.prompt, "output": str(args.output), "seed": args.seed}]
    else:
        items = json.loads(args.manifest.read_text(encoding="utf-8"))
        if not isinstance(items, list) or not items:
            print("Error: manifest must be a non-empty JSON list.", file=sys.stderr)
            return 2
    return run_batch_items(args, items)


if __name__ == "__main__":
    raise SystemExit(main())
