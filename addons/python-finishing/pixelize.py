#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Shared pixel-art finishing step: nearest-neighbor downscale and palette quantization."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from PIL import Image


def _get_pixels(img: Image.Image):
    """Return flattened pixel data without Pillow 13+ deprecation warnings."""
    if hasattr(img, "get_flattened_data"):
        return img.get_flattened_data()
    return img.getdata()


def _build_palette_image(rgb_colors: list[tuple[int, int, int]]) -> Image.Image:
    """Create a 256-entry 'P' palette image padded with a real color (never dummy black)."""
    if not rgb_colors:
        raise ValueError("Palette must contain at least one visible RGB color.")
    trimmed = rgb_colors[:256]
    pad_color = trimmed[-1]
    padded = trimmed + [pad_color] * (256 - len(trimmed))
    flat: list[int] = []
    for r, g, b in padded:
        flat.extend((r, g, b))
    pal_img = Image.new("P", (1, 1))
    pal_img.putpalette(flat)
    return pal_img


def _load_master_palette(palette_path: Path, max_colors: int = 256) -> Image.Image:
    """Extract unique visible RGB colors from a palette image into a Pillow 'P' palette."""
    with Image.open(palette_path) as raw:
        rgba = raw.convert("RGBA")
        seen: dict[tuple[int, int, int], None] = {}
        for r, g, b, a in _get_pixels(rgba):
            if a > 0:
                seen[(r, g, b)] = None
        unique = list(seen.keys())
        if not unique:
            raise ValueError(f"Palette image '{palette_path}' contains no visible pixels.")
        if len(unique) > max_colors:
            strip = Image.new("RGB", (len(unique), 1))
            strip.putdata(unique)
            quant = strip.quantize(
                colors=max_colors,
                method=Image.Quantize.MEDIANCUT,
                dither=Image.Dither.NONE,
            )
            return _palette_from_p_image(quant)
        return _build_palette_image(unique)


def _palette_from_p_image(p_img: Image.Image) -> Image.Image:
    """Extract only used RGB colors from a 'P' image and build a safe padded palette."""
    raw_palette = p_img.getpalette() or []
    used_indices = sorted({idx for _, idx in (p_img.getcolors(maxcolors=256) or [])})
    rgb_colors: list[tuple[int, int, int]] = []
    for idx in used_indices:
        base = idx * 3
        if base + 2 < len(raw_palette):
            rgb_colors.append((raw_palette[base], raw_palette[base + 1], raw_palette[base + 2]))
    return _build_palette_image(rgb_colors)


BAYER_4X4: tuple[tuple[float, ...], ...] = (
    ((0.0 + 0.5) / 16.0 - 0.5, (8.0 + 0.5) / 16.0 - 0.5, (2.0 + 0.5) / 16.0 - 0.5, (10.0 + 0.5) / 16.0 - 0.5),
    ((12.0 + 0.5) / 16.0 - 0.5, (4.0 + 0.5) / 16.0 - 0.5, (14.0 + 0.5) / 16.0 - 0.5, (6.0 + 0.5) / 16.0 - 0.5),
    ((3.0 + 0.5) / 16.0 - 0.5, (11.0 + 0.5) / 16.0 - 0.5, (1.0 + 0.5) / 16.0 - 0.5, (9.0 + 0.5) / 16.0 - 0.5),
    ((15.0 + 0.5) / 16.0 - 0.5, (7.0 + 0.5) / 16.0 - 0.5, (13.0 + 0.5) / 16.0 - 0.5, (5.0 + 0.5) / 16.0 - 0.5),
)


def _apply_bayer_pre_dither(rgb_img: Image.Image, spread: float = 18.0) -> Image.Image:
    """Apply subtle 4x4 ordered Bayer offset before nearest-color palette quantization."""
    w, h = rgb_img.size
    src = list(_get_pixels(rgb_img))
    out: list[tuple[int, int, int]] = []
    for idx, (r, g, b) in enumerate(src):
        x = idx % w
        y = idx // w
        delta = int(round(BAYER_4X4[y & 3][x & 3] * spread))
        out.append((
            max(0, min(255, r + delta)),
            max(0, min(255, g + delta)),
            max(0, min(255, b + delta)),
        ))
    res = Image.new("RGB", (w, h))
    res.putdata(out)
    return res


def pixelize_image(
    input_path: Path,
    output_path: Path,
    size: int = 64,
    colors: int = 16,
    palette_path: Path | None = None,
    dither: str = "none",
    width: int | None = None,
    height: int | None = None,
    alpha_threshold: int = 0,
) -> dict[str, object]:
    """Downscale an image with nearest-neighbor resampling and quantize its palette.

    Preserves transparency when the downscaled image contains alpha < 255.
    Supports square --size or explicit non-square --width / --height for UI assets.
    """
    target_w = width if width is not None else size
    target_h = height if height is not None else size
    if target_w <= 0 or target_h <= 0:
        raise ValueError("Target dimensions (--size / --width / --height) must be positive integers.")
    if not (1 <= colors <= 256):
        raise ValueError("--colors must be between 1 and 256.")
    if dither not in ("none", "floyd", "bayer"):
        raise ValueError("--dither must be 'none', 'floyd', or 'bayer'.")
    if not (0 <= alpha_threshold <= 255):
        raise ValueError("--alpha-threshold must be between 0 and 255.")

    pil_dither = Image.Dither.FLOYDSTEINBERG if dither == "floyd" else Image.Dither.NONE
    master_palette = (
        _load_master_palette(palette_path, max_colors=256) if palette_path is not None else None
    )

    with Image.open(input_path) as img:
        rgba = img.convert("RGBA")
        downscaled = rgba.resize((target_w, target_h), resample=Image.Resampling.NEAREST)
        if alpha_threshold > 0:
            snapped = [
                (r, g, b, 255) if a >= alpha_threshold else (0, 0, 0, 0)
                for r, g, b, a in _get_pixels(downscaled)
            ]
            downscaled = Image.new("RGBA", (target_w, target_h))
            downscaled.putdata(snapped)
        alpha = downscaled.getchannel("A")
        alpha_min, _ = alpha.getextrema()
        has_alpha = alpha_min < 255

        output_path.parent.mkdir(parents=True, exist_ok=True)

        if not has_alpha:
            rgb = downscaled.convert("RGB")
            if dither == "bayer":
                rgb = _apply_bayer_pre_dither(rgb)
            if master_palette is not None:
                quantized = rgb.quantize(palette=master_palette, dither=pil_dither)
            else:
                quantized = rgb.quantize(
                    colors=colors,
                    method=Image.Quantize.MEDIANCUT,
                    dither=pil_dither,
                )
            quantized.save(output_path)
            used_colors = len(quantized.getcolors(maxcolors=256) or [])
            return {
                "size": (target_w, target_h),
                "mode": "P",
                "colors": used_colors,
                "has_alpha": False,
            }

        # Transparency-preserving quantization: build adaptive palette from visible pixels only
        visible_rgbs = [(r, g, b) for r, g, b, a in _get_pixels(downscaled) if a > 0]
        if not visible_rgbs:
            downscaled.save(output_path)
            return {
                "size": (target_w, target_h),
                "mode": "RGBA",
                "colors": 0,
                "has_alpha": True,
            }

        if master_palette is not None:
            target_palette = master_palette
        else:
            strip = Image.new("RGB", (len(visible_rgbs), 1))
            strip.putdata(visible_rgbs)
            strip_q = strip.quantize(
                colors=colors,
                method=Image.Quantize.MEDIANCUT,
                dither=Image.Dither.NONE,
            )
            target_palette = _palette_from_p_image(strip_q)

        rgb_for_q = downscaled.convert("RGB")
        if dither == "bayer":
            rgb_for_q = _apply_bayer_pre_dither(rgb_for_q)
        quantized_rgb = rgb_for_q.quantize(palette=target_palette, dither=pil_dither).convert("RGB")
        out_pixels: list[tuple[int, int, int, int]] = []
        unique_visible: set[tuple[int, int, int]] = set()
        for (r, g, b), a in zip(_get_pixels(quantized_rgb), _get_pixels(alpha)):
            if a == 0:
                out_pixels.append((0, 0, 0, 0))
            else:
                out_pixels.append((r, g, b, a))
                unique_visible.add((r, g, b))

        out_img = Image.new("RGBA", (target_w, target_h))
        out_img.putdata(out_pixels)
        out_img.save(output_path)
        return {
            "size": (target_w, target_h),
            "mode": "RGBA",
            "colors": len(unique_visible),
            "has_alpha": True,
        }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Nearest-neighbor downscale and palette-quantize an image for pixel-art assets."
    )
    parser.add_argument(
        "--input",
        required=True,
        type=Path,
        help="Path to the source image (from any generator, asset pack, or editor).",
    )
    parser.add_argument(
        "--output",
        required=True,
        type=Path,
        help="Destination PNG path (parent directories are created automatically).",
    )
    parser.add_argument(
        "--size",
        type=int,
        default=64,
        help="Target square pixel dimensions (default: 64 for 64x64).",
    )
    parser.add_argument(
        "--width",
        type=int,
        default=None,
        help="Optional target width for non-square UI assets (defaults to --size).",
    )
    parser.add_argument(
        "--height",
        type=int,
        default=None,
        help="Optional target height for non-square UI assets (defaults to --size).",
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
        help="Optional master palette image (e.g. assets/palette.png) to quantize against.",
    )
    parser.add_argument(
        "--dither",
        choices=("none", "floyd", "bayer"),
        default="none",
        help="Dithering mode: 'none' (default), 'floyd' (Floyd-Steinberg), or 'bayer' (4x4 ordered).",
    )
    parser.add_argument(
        "--alpha-threshold",
        type=int,
        default=0,
        help="Optional hard alpha cutoff (0 = preserve soft alpha, 1..255 = snap alpha < threshold to 0).",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        info = pixelize_image(
            input_path=args.input,
            output_path=args.output,
            size=args.size,
            colors=args.colors,
            palette_path=args.palette,
            dither=args.dither,
            width=args.width,
            height=args.height,
            alpha_threshold=args.alpha_threshold,
        )
    except (ValueError, FileNotFoundError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    out_w, out_h = info["size"]
    alpha_note = ", alpha preserved" if info["has_alpha"] else ""
    print(
        f"Saved {out_w}x{out_h} ({info['colors']}-color, {info['mode']}{alpha_note}) "
        f"texture to {args.output}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
