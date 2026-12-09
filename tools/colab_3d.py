#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Generate low-poly retro 3D props on Colab GPU (TRELLIS.2 / TRELLIS) and archive to Drive."""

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
    resolve_asset_drive_segments,
)


def build_3d_job_config(args: argparse.Namespace) -> dict:
    raw_segs = resolve_asset_drive_segments(
        "model_raw_3d",
        project=args.project,
        level=args.level,
        subdir=args.name,
    )
    lowpoly_segs = resolve_asset_drive_segments(
        "model_gltf",
        project=args.project,
        level=args.level,
    )
    return {
        "name": args.name,
        "backend": args.backend,
        "model_repo": args.model_repo,
        "project": args.project,
        "level": args.level,
        "input_image_remote": "/content/input_concept.png",
        "palette_remote": "/content/palette.png" if args.palette else None,
        "seed": args.seed,
        "target_faces": args.target_faces,
        "height_meters": args.height_meters,
        "tex_size": args.tex_size,
        "colors": args.colors,
        "remesh": args.remesh,
        "hf_cache_dir": COLAB_HF_CACHE_DIR if not args.no_mount_drive else "/content/hf_cache",
        "raw_drive_dir": f"{DRIVE_MOUNT_ROOT}/{'/'.join(raw_segs)}" if not args.no_mount_drive else None,
        "lowpoly_drive_dir": f"{DRIVE_MOUNT_ROOT}/{'/'.join(lowpoly_segs)}" if not args.no_mount_drive else None,
        "raw_output_remote": f"/content/{args.name}_raw.glb",
        "local_output_remote": f"/content/out_{args.name}.glb",
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Generate an Image-to-3D low-poly retro glTF/GLB prop on Colab (TRELLIS.2) and archive to Drive."
    )
    parser.add_argument("--image", required=True, type=Path, help="Input concept art image (e.g., from Nano Banana).")
    parser.add_argument("--name", required=True, help="Prop stem name (e.g., 'gargoyle_statue').")
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Local output .glb path (defaults to assets/models/<name>.glb).",
    )
    parser.add_argument(
        "--backend",
        choices=("trellis2", "trellis1", "triposr"),
        default="trellis2",
        help="Open-source 3D generator backend: 'trellis2' (L4/A100, default), 'trellis1', or 'triposr' (fast T4-friendly).",
    )
    parser.add_argument(
        "--model-repo",
        default=None,
        help="Optional HuggingFace repo override.",
    )
    parser.add_argument("--project", default=DEFAULT_PROJECT)
    parser.add_argument("--level", default=DEFAULT_LEVEL)
    parser.add_argument("--target-faces", type=int, default=600, help="Target triangle count after decimation (default: 600).")
    parser.add_argument("--height-meters", type=float, default=1.0, help="Normalized Y-height in Godot meters (default: 1.0).")
    parser.add_argument("--tex-size", type=int, default=128, help="Pixelized albedo texture size on low-poly GLB (default: 128).")
    parser.add_argument("--colors", type=int, default=24, help="Palette color count when --palette is omitted (default: 24).")
    parser.add_argument("--palette", type=Path, default=None, help="Optional master palette image for texture quantization.")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--remesh", action="store_true", help="Enable TRELLIS.2 remesh pass before decimation.")
    parser.add_argument("--gpu", default="L4", choices=("T4", "L4", "G4", "A100", "H100"))
    parser.add_argument("--session", default="trellis-3d")
    parser.add_argument("--reuse-session", action="store_true")
    parser.add_argument("--keep", action="store_true", help="Keep Colab session alive for generating more 3D props.")
    parser.add_argument(
        "--no-mount-drive",
        action="store_true",
        help="Run fully headlessly without interactive `colab drivemount`; downloads raw+lowpoly and syncs to Drive via `drive_sync.py`.",
    )
    parser.add_argument("--no-catalog", action="store_true", help="Skip updating catalog.json locally via drive_sync.py.")
    parser.add_argument("--dry-run", action="store_true", help="Print resolved job config without spinning up Colab.")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if not args.image.is_file():
        print(f"Error: input image not found: {args.image}", file=sys.stderr)
        return 2
    if args.palette and not args.palette.is_file():
        print(f"Error: palette file not found: {args.palette}", file=sys.stderr)
        return 2

    if args.model_repo is None:
        default_repos = {
            "trellis2": "microsoft/TRELLIS.2-4B",
            "trellis1": "microsoft/TRELLIS-image-large",
            "triposr": "stabilityai/TripoSR",
        }
        args.model_repo = default_repos[args.backend]

    output_path = args.output or (Path("assets/models") / f"{args.name}.glb")
    job_cfg = build_3d_job_config(args)

    if args.dry_run:
        print(json.dumps({"job": job_cfg, "local_output": str(output_path)}, indent=2))
        return 0

    remote_script = SCRIPT_DIR / "colab" / "gen_3d_trellis.py"
    with tempfile.TemporaryDirectory(prefix="colab_3d_") as tmp_dir:
        cfg_file = Path(tmp_dir) / "job_3d.json"
        cfg_file.write_text(json.dumps(job_cfg, indent=2), encoding="utf-8")

        with ColabSession(
            args.session,
            gpu=args.gpu,
            high_mem=(args.gpu == "A100"),
            mount_drive=not args.no_mount_drive,
            keep=args.keep,
            reuse_existing=args.reuse_session,
        ) as sess:
            sess.upload(cfg_file, "/content/job_3d.json")
            sess.upload(args.image, job_cfg["input_image_remote"])
            if args.palette:
                sess.upload(args.palette, job_cfg["palette_remote"])
            sess.exec_file(remote_script, timeout=0.0, include_hf_token=True)
            sess.download(job_cfg["local_output_remote"], output_path)
            raw_local_path = output_path.with_name(f"{args.name}_raw.glb")
            if args.no_mount_drive:
                sess.download(job_cfg["raw_output_remote"], raw_local_path)

    print(f"Saved low-poly 3D model -> {output_path}")

    if not args.no_catalog:
        if args.no_mount_drive and raw_local_path.is_file():
            subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT_DIR / "drive_sync.py"),
                    "push",
                    str(raw_local_path),
                    "--kind",
                    "model_raw_3d",
                    "--project",
                    args.project,
                    "--level",
                    args.level,
                    "--subdir",
                    args.name,
                    "--tier",
                    "tier2-colab",
                    "--model",
                    args.model_repo,
                    "--seed",
                    str(args.seed),
                ],
                check=False,
            )
            subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT_DIR / "drive_sync.py"),
                    "push",
                    str(args.image),
                    "--kind",
                    "model_raw_3d",
                    "--project",
                    args.project,
                    "--level",
                    args.level,
                    "--subdir",
                    args.name,
                    "--tier",
                    "tier2-colab",
                ],
                check=False,
            )
        sync_cmd = [
            sys.executable,
            str(SCRIPT_DIR / "drive_sync.py"),
            "push",
            str(output_path),
            "--kind",
            "model_gltf",
            "--project",
            args.project,
            "--level",
            args.level,
            "--tier",
            "tier2-colab",
            "--model",
            args.model_repo,
            "--seed",
            str(args.seed),
            "--tag",
            f"faces:{args.target_faces}",
        ]
        subprocess.run(sync_cmd, check=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
