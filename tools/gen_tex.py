#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Generate or finish pixel-art textures locally (mflux) or on Colab, preserving high-res raw originals."""

from __future__ import annotations

import argparse
from collections import deque
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from pipeline_config import (  # noqa: E402
    DEFAULT_LEVEL,
    DEFAULT_PROJECT,
    load_pipeline_config,
    load_setting_preset,
    local_raw_texture_path,
    parse_lora_spec,
    resolve_lora_file,
    resolve_palette_file,
)
from pixelize import pixelize_image  # noqa: E402

MODEL_CONFIGS: dict[str, dict[str, str]] = {
    "flux3-image-klein": {
        "bin": "mflux-generate-flux3",
        "model": "flux3-image-klein",
        "quantize": "8",
        "steps": "16",
    },
    "qwen-image-2.1-turbo": {
        "bin": "mflux-generate-qwen-2.1",
        "model": "qwen-image-2.1-turbo",
        "quantize": "8",
        "steps": "8",
    },
    "krea-2": {
        "bin": "mflux-generate-krea2",
        "model": "krea-2",
        "quantize": "8",
        "steps": "8",
    },
}


def find_mflux_executable(bin_name: str) -> str:
    """Locate an mflux CLI executable on PATH or in ~/.local/bin."""
    exe = shutil.which(bin_name)
    if exe:
        return exe
    fallback = Path.home() / ".local" / "bin" / bin_name
    if fallback.is_file():
        return str(fallback)
    raise FileNotFoundError(
        f"Could not find '{bin_name}'. Install mflux with: uv tool install --upgrade mflux"
    )


def resolve_effective_settings(
    args: argparse.Namespace,
) -> tuple[str | None, list[tuple[Path, float]], Path | None, str, str]:
    """Resolve prompt triggers, stacked LoRA (path, scale) pairs, palette, project, and level."""
    project = args.project
    level = args.level
    prompt: str | None = args.prompt
    palette_path: Path | None = args.palette
    loras: list[tuple[Path, float]] = []

    if args.setting:
        preset = load_setting_preset(args.setting)
        project = preset.project
        level = preset.level

        triggers: list[str] = []
        for lora_name, scale, trigger in (
            (preset.style_lora, preset.style_scale, preset.style_trigger),
            (preset.setting_lora, preset.setting_scale, preset.setting_trigger),
        ):
            if not lora_name or scale <= 0:
                continue
            resolved = resolve_lora_file(
                lora_name,
                project=project,
                level=level,
                model_family=preset.model_family,
            )
            if resolved is not None:
                loras.append((resolved, scale))
                if trigger:
                    triggers.append(trigger)
            else:
                print(
                    f"Note: preset LoRA '{lora_name}' not cached locally; skipping "
                    f"(run `uv run tools/drive_sync.py pull-loras --project {project} --level {level}` once trained).",
                    file=sys.stderr,
                )

        if prompt and triggers:
            missing_triggers = [t for t in triggers if t.lower() not in prompt.lower()]
            if missing_triggers:
                prompt = f"{', '.join(missing_triggers)}, {prompt}"

        if palette_path is None and preset.palette:
            resolved_pal = resolve_palette_file(preset.palette, project=project, level=level)
            if resolved_pal is not None:
                palette_path = resolved_pal

    # Apply enabled LoRAs, style prefix/suffix, and palette from `<game-dir>/pipeline.config.json`
    pipe_visual = load_pipeline_config().get("visual", {})
    if isinstance(pipe_visual, dict):
        if palette_path is None and pipe_visual.get("palette"):
            resolved_pal = resolve_palette_file(str(pipe_visual["palette"]), project=project, level=level)
            if resolved_pal is not None:
                palette_path = resolved_pal
        if not args.setting:
            for lora_entry in pipe_visual.get("loras") or []:
                if not isinstance(lora_entry, dict) or not lora_entry.get("enabled"):
                    continue
                lname = str(lora_entry.get("name") or "").strip()
                lscale = float(lora_entry.get("scale") or 0.0)
                ltrigger = str(lora_entry.get("trigger") or "").strip()
                if not lname or lscale <= 0:
                    continue
                resolved = resolve_lora_file(lname, project=project, level=level)
                if resolved is not None:
                    loras.append((resolved, lscale))
                    if prompt and ltrigger and ltrigger.lower() not in prompt.lower():
                        prompt = f"{ltrigger}, {prompt}"
        if prompt:
            prefix = str(pipe_visual.get("style_prefix") or "").strip()
            suffix = str(pipe_visual.get("style_suffix") or "").strip()
            if prefix and prefix.lower() not in prompt.lower():
                prompt = f"{prefix}, {prompt}"
            if suffix and suffix.lower() not in prompt.lower():
                prompt = f"{prompt}, {suffix}"

    for raw_spec in args.lora or []:
        name_or_path, scale = parse_lora_spec(raw_spec)
        resolved = resolve_lora_file(name_or_path, project=project, level=level)
        if resolved is None:
            raise FileNotFoundError(
                f"LoRA '{name_or_path}' not found locally or in ~/.cache/dungeon-assets/loras/."
            )
        loras.append((resolved, scale))

    return prompt, loras, palette_path, project, level


def build_mflux_command(
    *,
    mflux_bin: str,
    model_key: str,
    prompt: str,
    raw_path: Path,
    gen_size: int = 512,
    steps: int | None = None,
    seed: int | None = None,
    loras: list[tuple[Path, float]] | None = None,
) -> list[str]:
    """Construct the mflux CLI invocation with optional stacked LoRAs."""
    cfg = MODEL_CONFIGS[model_key]
    effective_steps = str(steps) if steps is not None else cfg["steps"]
    cmd = [
        mflux_bin,
        "--model",
        cfg["model"],
        "-q",
        cfg["quantize"],
        "--steps",
        effective_steps,
        "--width",
        str(gen_size),
        "--height",
        str(gen_size),
        "--prompt",
        prompt,
        "--output",
        str(raw_path),
    ]
    if seed is not None:
        cmd.extend(["--seed", str(seed)])
    for lora_path, scale in loras or []:
        cmd.extend(["--lora", str(lora_path), str(scale)])
    return cmd


DEFAULT_TIER3_IMAGE_MODEL = "gemini-nano-banana-3"


def build_tier3_image_command(
    *,
    gemini_bin: str,
    prompt: str,
    raw_path: Path,
    model: str = DEFAULT_TIER3_IMAGE_MODEL,
    refs: list[Path] | None = None,
    aspect_ratio: str = "1:1",
    image_size: str = "1K",
    transparent: bool = False,
) -> list[str]:
    """Construct the `gemini-api image` CLI invocation for Tier 3 Nano Banana generation/editing."""
    effective_prompt = prompt
    if transparent and "transparent" not in effective_prompt.lower():
        effective_prompt = f"{effective_prompt}, isolated subject on fully transparent alpha background, no background box"
    cmd = [
        gemini_bin,
        "image",
        effective_prompt,
        "-m",
        model,
        "--aspect-ratio",
        aspect_ratio,
        "--image-size",
        image_size,
        "--out",
        str(raw_path),
    ]
    for ref in refs or []:
        cmd.extend(["-i", str(ref)])
    return cmd


def cutout_border_background(
    input_path: Path,
    output_path: Path,
    *,
    tolerance: int = 28,
) -> bool:
    """Remove a uniform exterior background via border-connected flood fill while preserving interior dark pixels.

    Returns True if any border pixels were made transparent (or image already had alpha).
    """
    with Image.open(input_path) as raw:
        rgba = raw.convert("RGBA")
        w, h = rgba.size
        a_min, _ = rgba.getchannel("A").getextrema()
        if a_min < 255:
            rgba.save(output_path)
            return True

        px = rgba.load()
        assert px is not None
        # Sample corners to determine dominant exterior matte color
        corners = [px[0, 0], px[w - 1, 0], px[0, h - 1], px[w - 1, h - 1]]
        bg_r = sorted(c[0] for c in corners)[len(corners) // 2]
        bg_g = sorted(c[1] for c in corners)[len(corners) // 2]
        bg_b = sorted(c[2] for c in corners)[len(corners) // 2]

        def _matches_bg(x: int, y: int) -> bool:
            r, g, b, a = px[x, y]
            if a == 0:
                return True
            return (
                abs(r - bg_r) <= tolerance
                and abs(g - bg_g) <= tolerance
                and abs(b - bg_b) <= tolerance
            )

        visited = bytearray(w * h)
        q: deque[tuple[int, int]] = deque()
        for x in range(w):
            for y in (0, h - 1):
                if _matches_bg(x, y):
                    visited[y * w + x] = 1
                    q.append((x, y))
        for y in range(1, h - 1):
            for x in (0, w - 1):
                if _matches_bg(x, y):
                    visited[y * w + x] = 1
                    q.append((x, y))

        removed = 0
        while q:
            cx, cy = q.popleft()
            px[cx, cy] = (0, 0, 0, 0)
            removed += 1
            for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                if 0 <= nx < w and 0 <= ny < h:
                    idx = ny * w + nx
                    if not visited[idx] and _matches_bg(nx, ny):
                        visited[idx] = 1
                        q.append((nx, ny))

        output_path.parent.mkdir(parents=True, exist_ok=True)
        rgba.save(output_path)
        return removed > 0


def sync_textures_to_drive(
    *,
    finished_path: Path,
    raw_path: Path | None,
    project: str,
    level: str,
    tier: str,
    model: str | None,
    prompt: str | None,
    seed: int | None,
    loras: list[tuple[Path, float]],
    palette_path: Path | None,
) -> None:
    """Push raw + finished textures (or UI icons) to My Drive/Assets in-place via drive_sync.py."""
    sync_script = SCRIPT_DIR / "drive_sync.py"
    lora_tags = [f"{p.name}:{s}" for p, s in loras]

    def _infer_finished_kind(path: Path) -> tuple[str, str | None]:
        parts = path.as_posix().split("/")
        if "ui" in parts:
            idx = parts.index("ui")
            sub = "/".join(parts[idx + 1 : -1]) or None
            return "ui", sub
        return "texture_finished", None

    def _push(path: Path, kind: str, subdir: str | None = None) -> None:
        cmd = [
            sys.executable,
            str(sync_script),
            "push",
            str(path),
            "--kind",
            kind,
            "--project",
            project,
            "--level",
            level,
            "--tier",
            tier,
            "--force",
        ]
        if subdir:
            cmd.extend(["--subdir", subdir])
        if model:
            cmd.extend(["--model", model])
        if prompt:
            cmd.extend(["--prompt", prompt])
        if seed is not None:
            cmd.extend(["--seed", str(seed)])
        for lt in lora_tags:
            cmd.extend(["--lora", lt])
        if palette_path:
            cmd.extend(["--palette", palette_path.name])
        subprocess.run(cmd, check=True)

    if raw_path is not None and raw_path.is_file():
        _push(raw_path, "texture_raw")
    fin_kind, fin_subdir = _infer_finished_kind(finished_path)
    _push(finished_path, fin_kind, fin_subdir)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Generate a high-resolution texture (local mflux or Colab) and finish it with "
            "the shared Pillow pixelizer while archiving the high-res raw original by default."
        )
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument(
        "--prompt",
        help="Text prompt describing the texture to generate.",
    )
    source.add_argument(
        "--input",
        type=Path,
        help="Existing high-res source image (e.g. from Nano Banana) to archive and pixelize.",
    )
    parser.add_argument(
        "--output",
        required=True,
        type=Path,
        help="Output finished PNG path inside the repository (e.g. assets/textures/crate.png).",
    )
    parser.add_argument(
        "--backend",
        choices=("local", "colab", "tier3"),
        default="local",
        help="Execution backend for --prompt: 'local' (Tier 1 mflux), 'colab' (Tier 2 GPU), or 'tier3' (gemini-api Nano Banana 3).",
    )
    parser.add_argument(
        "--tier3-model",
        default=DEFAULT_TIER3_IMAGE_MODEL,
        help=f"Gemini image model when --backend tier3 is used (default: {DEFAULT_TIER3_IMAGE_MODEL}).",
    )
    parser.add_argument(
        "--ref",
        action="append",
        type=Path,
        default=[],
        help="Repeatable reference or edit source image (-i) for --backend tier3.",
    )
    parser.add_argument(
        "--aspect-ratio",
        default="1:1",
        help="Aspect ratio for --backend tier3 (default: 1:1).",
    )
    parser.add_argument(
        "--image-size",
        default="1K",
        help="Output resolution tier for --backend tier3 (e.g. 512, 1K, 2K; default: 1K).",
    )
    parser.add_argument(
        "--transparent",
        action="store_true",
        help="Request native transparent alpha background on --backend tier3.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Preview the Tier 3 gemini-api command without invoking it.",
    )
    parser.add_argument(
        "--model",
        choices=tuple(MODEL_CONFIGS.keys()),
        default="flux3-image-klein",
        help="Local mflux model preset (default: flux3-image-klein).",
    )
    parser.add_argument(
        "--gen-size",
        type=int,
        default=512,
        help="High-res generation dimensions before downscaling (default: 512; e.g. 512 or 1024).",
    )
    parser.add_argument(
        "--size",
        type=int,
        default=64,
        help="Target square pixelized dimensions (default: 64 for 64x64).",
    )
    parser.add_argument(
        "--width",
        type=int,
        default=None,
        help="Optional explicit pixelized width for non-square UI assets (defaults to --size).",
    )
    parser.add_argument(
        "--height",
        type=int,
        default=None,
        help="Optional explicit pixelized height for non-square UI assets (defaults to --size).",
    )
    parser.add_argument(
        "--alpha-threshold",
        type=int,
        default=0,
        help="Snap alpha >= threshold to 255 and < threshold to 0 (e.g. 128 for crisp pixel-art icons; default: 0).",
    )
    parser.add_argument(
        "--auto-cutout-bg",
        action="store_true",
        help="Strip uniform border-connected exterior background into transparent alpha before pixelizing.",
    )
    parser.add_argument(
        "--cutout-tolerance",
        type=int,
        default=28,
        help="Per-channel RGB tolerance for --auto-cutout-bg (default: 28).",
    )
    parser.add_argument(
        "--colors",
        type=int,
        default=16,
        help="Adaptive palette color count when --palette is not given (default: 16).",
    )
    parser.add_argument(
        "--palette",
        type=Path,
        default=None,
        help="Optional master palette image to quantize against.",
    )
    parser.add_argument(
        "--dither",
        choices=("none", "floyd", "bayer"),
        default="none",
        help="Dithering mode: 'none' (default, crisp 3D textures), 'floyd', or 'bayer'.",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=None,
        help="Optional integer seed for reproducible generation.",
    )
    parser.add_argument(
        "--steps",
        type=int,
        default=None,
        help="Optional inference step count override (defaults to the selected model's preset).",
    )
    parser.add_argument(
        "--lora",
        action="append",
        default=[],
        help="Repeatable LoRA spec 'path_or_name[:scale]' (default scale 1.0). Resolves cached Drive LoRAs automatically.",
    )
    parser.add_argument(
        "--setting",
        default=None,
        help="Setting preset (e.g. 'sunken-nave', 'retro-style') loading stacked Style+Setting LoRAs and palette.",
    )
    parser.add_argument(
        "--project",
        default=DEFAULT_PROJECT,
        help=f"Project name for raw cache & Drive organization (default: {DEFAULT_PROJECT}).",
    )
    parser.add_argument(
        "--level",
        default=DEFAULT_LEVEL,
        help=f"Level/biome name for raw cache & Drive organization (default: {DEFAULT_LEVEL}).",
    )
    parser.add_argument(
        "--raw-output",
        type=Path,
        default=None,
        help="Explicit path for saving the high-res raw PNG (defaults to ~/.cache/dungeon-assets/raw/<project>/<level>/<stem>_raw.png).",
    )
    parser.add_argument(
        "--no-save-raw",
        action="store_true",
        help="Opt out of preserving the high-res raw image (not recommended; raw originals feed LoRA training).",
    )
    parser.add_argument(
        "--sync-drive",
        action="store_true",
        help="Upload both raw and finished textures to My Drive/Assets and update catalog.json.",
    )
    parser.add_argument(
        "--gpu",
        default="L4",
        choices=("T4", "L4", "A100", "H100"),
        help="Colab GPU accelerator when --backend colab is used (default: L4).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    if args.backend == "colab":
        if args.prompt is None:
            print("Error: --backend colab requires --prompt.", file=sys.stderr)
            return 2
        colab_tex = SCRIPT_DIR / "colab_tex.py"
        cmd = [
            sys.executable,
            str(colab_tex),
            "single",
            "--prompt",
            args.prompt,
            "--output",
            str(args.output),
            "--project",
            args.project,
            "--level",
            args.level,
            "--gen-size",
            str(args.gen_size),
            "--size",
            str(args.size),
            "--colors",
            str(args.colors),
            "--dither",
            args.dither,
            "--gpu",
            args.gpu,
        ]
        if args.seed is not None:
            cmd.extend(["--seed", str(args.seed)])
        if args.setting:
            cmd.extend(["--setting", args.setting])
        for lora in args.lora or []:
            cmd.extend(["--lora", lora])
        if args.palette:
            cmd.extend(["--palette", str(args.palette)])
        return subprocess.run(cmd).returncode

    try:
        prompt, loras, palette_path, project, level = resolve_effective_settings(args)
    except (FileNotFoundError, KeyError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    raw_dest: Path | None = None
    if not args.no_save_raw:
        raw_dest = (
            args.raw_output.expanduser()
            if args.raw_output is not None
            else local_raw_texture_path(args.output, project=project, level=level)
        )

    def _finish_source(src_img: Path) -> dict[str, object]:
        if args.auto_cutout_bg:
            with tempfile.TemporaryDirectory(prefix="gen_tex_cutout_") as tmp_cut:
                cut_path = Path(tmp_cut) / "cutout.png"
                cutout_border_background(src_img, cut_path, tolerance=args.cutout_tolerance)
                return pixelize_image(
                    input_path=cut_path,
                    output_path=args.output,
                    size=args.size,
                    colors=args.colors,
                    palette_path=palette_path,
                    dither=args.dither,
                    width=args.width,
                    height=args.height,
                    alpha_threshold=args.alpha_threshold,
                )
        return pixelize_image(
            input_path=src_img,
            output_path=args.output,
            size=args.size,
            colors=args.colors,
            palette_path=palette_path,
            dither=args.dither,
            width=args.width,
            height=args.height,
            alpha_threshold=args.alpha_threshold,
        )

    if args.input is not None:
        if not args.input.is_file():
            print(f"Error: input image not found: {args.input}", file=sys.stderr)
            return 2
        archived_raw: Path | None = None
        if raw_dest is not None:
            raw_dest.parent.mkdir(parents=True, exist_ok=True)
            if args.input.resolve() != raw_dest.resolve():
                shutil.copy2(args.input, raw_dest)
            archived_raw = raw_dest
        try:
            info = _finish_source(args.input)
        except (ValueError, FileNotFoundError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 2

        if args.sync_drive:
            sync_textures_to_drive(
                finished_path=args.output,
                raw_path=archived_raw,
                project=project,
                level=level,
                tier="tier3-nano-banana",
                model=None,
                prompt=None,
                seed=args.seed,
                loras=loras,
                palette_path=palette_path,
            )

        w_out, h_out = info["size"]
        alpha_note = ", alpha preserved" if info["has_alpha"] else ""
        raw_note = f" (raw archived -> {archived_raw})" if archived_raw else ""
        print(
            f"Saved {w_out}x{h_out} ({info['colors']}-color, {info['mode']}{alpha_note}) "
            f"texture to {args.output}{raw_note}"
        )
        return 0

    if args.backend == "tier3":
        assert prompt is not None
        gemini_bin = shutil.which("gemini-api") or "gemini-api"
        with tempfile.TemporaryDirectory(prefix="gen_tex_tier3_") as tmp_dir:
            target_raw = raw_dest if raw_dest is not None else (Path(tmp_dir) / "raw.png")
            cmd = build_tier3_image_command(
                gemini_bin=gemini_bin,
                prompt=prompt,
                raw_path=target_raw,
                model=args.tier3_model,
                refs=args.ref,
                aspect_ratio=args.aspect_ratio,
                image_size=args.image_size,
                transparent=args.transparent,
            )
            if args.dry_run:
                print(json.dumps({"command": cmd, "output": str(args.output), "raw": str(target_raw)}, indent=2))
                return 0
            if not shutil.which("gemini-api"):
                print(
                    "Error: `gemini-api` CLI not found on PATH. Install it with: "
                    "curl -fsSL https://raw.githubusercontent.com/google-gemini/gemini-api-cli/main/scripts/install.sh | bash",
                    file=sys.stderr,
                )
                return 2
            target_raw.parent.mkdir(parents=True, exist_ok=True)
            proc = subprocess.run(cmd, check=True, capture_output=True, text=True)
            generated_path = Path(proc.stdout.strip().splitlines()[-1]) if proc.stdout.strip() else target_raw
            if not generated_path.is_file():
                generated_path = target_raw
            if raw_dest is not None and generated_path.resolve() != raw_dest.resolve():
                shutil.copy2(generated_path, raw_dest)
                generated_path = raw_dest
            info = _finish_source(generated_path)

        if args.sync_drive:
            sync_textures_to_drive(
                finished_path=args.output,
                raw_path=raw_dest,
                project=project,
                level=level,
                tier="tier3-nano-banana",
                model=args.tier3_model,
                prompt=prompt,
                seed=args.seed,
                loras=loras,
                palette_path=palette_path,
            )

        w_out, h_out = info["size"]
        alpha_note = ", alpha preserved" if info["has_alpha"] else ""
        raw_note = f" (raw -> {raw_dest})" if raw_dest else ""
        print(
            f"Saved {w_out}x{h_out} ({info['colors']}-color, {info['mode']}{alpha_note}) "
            f"texture to {args.output} [model={args.tier3_model}]{raw_note}"
        )
        return 0

    assert prompt is not None
    cfg = MODEL_CONFIGS[args.model]
    mflux_bin = find_mflux_executable(cfg["bin"])

    if raw_dest is not None:
        raw_dest.parent.mkdir(parents=True, exist_ok=True)
        cmd = build_mflux_command(
            mflux_bin=mflux_bin,
            model_key=args.model,
            prompt=prompt,
            raw_path=raw_dest,
            gen_size=args.gen_size,
            steps=args.steps,
            seed=args.seed,
            loras=loras,
        )
        subprocess.run(cmd, check=True)
        info = _finish_source(raw_dest)
    else:
        with tempfile.TemporaryDirectory(prefix="gen_tex_") as tmp_dir:
            tmp_raw = Path(tmp_dir) / "raw.png"
            cmd = build_mflux_command(
                mflux_bin=mflux_bin,
                model_key=args.model,
                prompt=prompt,
                raw_path=tmp_raw,
                gen_size=args.gen_size,
                steps=args.steps,
                seed=args.seed,
                loras=loras,
            )
            subprocess.run(cmd, check=True)
            info = _finish_source(tmp_raw)

    if args.sync_drive:
        sync_textures_to_drive(
            finished_path=args.output,
            raw_path=raw_dest,
            project=project,
            level=level,
            tier="tier1-local",
            model=args.model,
            prompt=prompt,
            seed=args.seed,
            loras=loras,
            palette_path=palette_path,
        )

    alpha_note = ", alpha preserved" if info["has_alpha"] else ""
    lora_note = f", loras={[p.name for p, _ in loras]}" if loras else ""
    raw_note = f" (raw {args.gen_size}x{args.gen_size} -> {raw_dest})" if raw_dest else ""
    print(
        f"Saved {args.size}x{args.size} ({info['colors']}-color, {info['mode']}{alpha_note}) "
        f"texture to {args.output} [model={args.model}{lora_note}]{raw_note}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
