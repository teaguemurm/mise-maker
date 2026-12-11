#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Ingest existing open-source, CC0, purchased, or hand-authored asset packs into a game repo.

Supports a `.zip` archive, a local directory, or a single file, applies optional
finishing using `<game-dir>/pipeline.config.json` (`none`, `pixelize`, `pack-spritesheet`,
or `audio-dsp`), records provenance in `<game-dir>/assets/provenance.json`, regenerates
`<game-dir>/assets/CREDITS.md`, and runs `asset_review.py scan` so imported assets appear
immediately in the Director's Console Asset Review Gate.
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from pipeline_config import (  # noqa: E402
    generate_credits_markdown,
    load_pipeline_config,
)

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp"}
AUDIO_EXTS = {".ogg", ".wav", ".mp3", ".flac"}
MODEL_EXTS = {".gltf", ".glb"}
ALLOWED_EXTS = IMAGE_EXTS | AUDIO_EXTS | MODEL_EXTS


def load_provenance(path: Path) -> dict[str, Any]:
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("assets"), dict):
                return data
        except (OSError, json.JSONDecodeError):
            pass
    return {"version": 1, "updated_at": "", "assets": {}}


def save_provenance(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data["version"] = 1
    data["updated_at"] = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    data["assets"] = dict(sorted(data.get("assets", {}).items()))
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def collect_source_files(source: Path, glob_pattern: str, tmp_dir: Path) -> list[Path]:
    src = source.expanduser().resolve()
    if not src.exists():
        raise FileNotFoundError(f"Source path not found: {src}")

    if src.is_file() and src.suffix.lower() == ".zip":
        extract_root = tmp_dir / "unzipped"
        extract_root.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(src, "r") as zf:
            for member in zf.infolist():
                if member.is_dir():
                    continue
                target = (extract_root / member.filename).resolve()
                if not target.is_relative_to(extract_root.resolve()):
                    continue
                if "__MACOSX" in member.filename or Path(member.filename).name.startswith("._"):
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(member) as src_fh, target.open("wb") as dst_fh:
                    shutil.copyfileobj(src_fh, dst_fh)
        scan_root = extract_root
    elif src.is_file():
        return [src]
    else:
        scan_root = src

    matched: list[Path] = []
    for p in sorted(scan_root.rglob("*")):
        if not p.is_file():
            continue
        if p.name.startswith(".") or p.suffix.lower() not in ALLOWED_EXTS:
            continue
        rel_str = p.relative_to(scan_root).as_posix()
        if glob_pattern and glob_pattern != "*" and not (
            fnmatch.fnmatch(p.name, glob_pattern) or fnmatch.fnmatch(rel_str, glob_pattern)
        ):
            continue
        matched.append(p)
    return matched


def ingest_files(
    *,
    game_dir: Path,
    source: Path,
    target_subdir: str,
    finish: str,
    audio_preset: str,
    glob_pattern: str,
    source_type: str,
    license_name: str,
    author: str,
    pack_name: str,
    source_url: str,
    attribution_required: bool,
    run_scan: bool = True,
) -> dict[str, Any]:
    game_root = game_dir.expanduser().resolve()
    assets_dir = game_root / "assets"
    target_dir = (assets_dir / target_subdir.strip("/")).resolve()
    if not target_dir.is_relative_to(assets_dir.resolve()):
        raise PermissionError("target-subdir must remain inside assets/")
    target_dir.mkdir(parents=True, exist_ok=True)

    pipe_cfg = load_pipeline_config(game_root)
    pix_cfg = pipe_cfg.get("visual", {}).get("pixelize", {})
    pack_cfg = pipe_cfg.get("visual", {}).get("sprite_packer", {})

    prov_path = assets_dir / "provenance.json"
    prov = load_provenance(prov_path)
    ingested: list[str] = []
    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat()

    with tempfile.TemporaryDirectory(prefix="director_ingest_") as td:
        files = collect_source_files(source, glob_pattern, Path(td))
        if not files:
            raise ValueError(f"No matching media files found in {source} (glob='{glob_pattern}').")

        for f in files:
            ext = f.suffix.lower()
            stem = f.stem.replace(" ", "_")

            if ext in IMAGE_EXTS and finish == "pixelize":
                out_file = target_dir / f"{stem}.png"
                cmd = [
                    "uv",
                    "run",
                    str(SCRIPT_DIR / "pixelize.py"),
                    "--input",
                    str(f),
                    "--output",
                    str(out_file),
                    "--size",
                    str(pix_cfg.get("size", 64)),
                    "--colors",
                    str(pix_cfg.get("colors", 16)),
                    "--dither",
                    str(pix_cfg.get("dither", "none")),
                    "--alpha-threshold",
                    str(pix_cfg.get("alpha_threshold", 128)),
                ]
                if pix_cfg.get("auto_cutout_bg"):
                    cmd.append("--auto-cutout-bg")
                pal = str(pipe_cfg.get("visual", {}).get("palette") or "").strip()
                if pal:
                    pal_p = (game_root / pal) if not Path(pal).is_absolute() else Path(pal)
                    if pal_p.is_file():
                        cmd.extend(["--palette", str(pal_p)])
                subprocess.run(cmd, check=True, cwd=str(game_root))
            elif ext in IMAGE_EXTS and finish == "pack-spritesheet":
                out_file = target_dir / f"{stem}.png"
                cmd = [
                    "uv",
                    "run",
                    str(SCRIPT_DIR / "pack_spritesheet.py"),
                    "--sheet",
                    str(f),
                    "--in-cols",
                    str(pack_cfg.get("cols", 4)),
                    "--in-rows",
                    "1",
                    "--cell-w",
                    str(pack_cfg.get("cell_w", 48)),
                    "--cell-h",
                    str(pack_cfg.get("cell_h", 48)),
                    "--cols",
                    str(pack_cfg.get("cols", 4)),
                    "--foot-margin",
                    str(pack_cfg.get("foot_margin", 2)),
                    "--target-height",
                    str(pack_cfg.get("target_height", 36)),
                    "--alpha-threshold",
                    str(pack_cfg.get("alpha_threshold", 128)),
                    "--align",
                    str(pack_cfg.get("align", "foot")),
                    "--output",
                    str(out_file),
                ]
                if pack_cfg.get("auto_cutout_bg", True):
                    cmd.append("--auto-cutout-bg")
                subprocess.run(cmd, check=True, cwd=str(game_root))
            elif ext in AUDIO_EXTS and finish == "audio-dsp":
                out_file = target_dir / f"{stem}.ogg"
                env = {**os.environ, "STUDIO_GAME_DIR": str(game_root)}
                cmd = [
                    "uv",
                    "run",
                    str(SCRIPT_DIR / "gen_audio.py"),
                    "finish",
                    "--input",
                    str(f),
                    "--output",
                    str(out_file),
                    "--preset",
                    audio_preset,
                ]
                subprocess.run(cmd, check=True, cwd=str(game_root), env=env)
            else:
                out_file = target_dir / f"{stem}{ext}"
                shutil.copy2(f, out_file)

            rel_asset = out_file.relative_to(assets_dir).as_posix()
            prov["assets"][rel_asset] = {
                "source_type": source_type,
                "license": license_name,
                "author": author,
                "pack_name": pack_name or source.stem,
                "source_url": source_url,
                "attribution_required": bool(attribution_required),
                "finish_mode": finish,
                "ingested_at": now,
            }
            ingested.append(rel_asset)

    save_provenance(prov_path, prov)

    credits_path = assets_dir / "CREDITS.md"
    if pipe_cfg.get("sourcing", {}).get("auto_generate_credits", True):
        generate_credits_markdown(prov_path, credits_path)

    if run_scan:
        subprocess.run(
            ["uv", "run", str(SCRIPT_DIR / "asset_review.py"), "scan", "--game-dir", str(game_root), "--scope", "all"],
            check=False,
            cwd=str(game_root),
        )

    return {
        "count": len(ingested),
        "ingested": ingested,
        "provenance_path": str(prov_path),
        "credits_path": str(credits_path),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Ingest an external CC0, open-source, paid, or local asset pack.")
    parser.add_argument("--game-dir", type=Path, required=True, help="Target game repository directory")
    parser.add_argument("--source", type=Path, required=True, help="Local .zip archive, folder, or media file")
    parser.add_argument("--target-subdir", default="textures", help="Subdirectory under assets/ (e.g. sprites, textures, audio, ui)")
    parser.add_argument("--finish", choices=("none", "pixelize", "pack-spritesheet", "audio-dsp"), default="none")
    parser.add_argument("--audio-preset", default="impact_dry", help="Audio DSP preset name when --finish audio-dsp")
    parser.add_argument("--glob", default="*", help="Optional filename glob filter (e.g. '*.png')")
    parser.add_argument("--source-type", choices=("cc0", "cc_by", "commercial", "hand_authored", "drive_reuse", "generated"), default="cc0")
    parser.add_argument("--license", dest="license_name", default="CC0-1.0")
    parser.add_argument("--author", default="Unknown")
    parser.add_argument("--pack-name", default="")
    parser.add_argument("--source-url", default="")
    parser.add_argument("--attribution-required", action="store_true")
    parser.add_argument("--rebuild-credits-only", action="store_true", help="Only regenerate assets/CREDITS.md from provenance.json")
    parser.add_argument("--no-scan", action="store_true")
    args = parser.parse_args()

    if args.rebuild_credits_only:
        assets_dir = args.game_dir.expanduser().resolve() / "assets"
        generate_credits_markdown(assets_dir / "provenance.json", assets_dir / "CREDITS.md")
        print(f"Rebuilt {assets_dir / 'CREDITS.md'}")
        return 0

    res = ingest_files(
        game_dir=args.game_dir,
        source=args.source,
        target_subdir=args.target_subdir,
        finish=args.finish,
        audio_preset=args.audio_preset,
        glob_pattern=args.glob,
        source_type=args.source_type,
        license_name=args.license_name,
        author=args.author,
        pack_name=args.pack_name,
        source_url=args.source_url,
        attribution_required=args.attribution_required,
        run_scan=not args.no_scan,
    )
    print(json.dumps(res, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
