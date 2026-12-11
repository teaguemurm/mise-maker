#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Foot-anchor sprite sheet frame aligner & grid packer.

Takes either:
  - A list/directory of individual frame PNGs (--frames / --input-dir), OR
  - A raw irregular/rough grid sprite sheet (--sheet + --in-cols + --in-rows),

extracts each frame's opaque bounding box, scales to a consistent pixel-art height
(if requested) using NEAREST resampling, and packs every frame onto a pixel-exact
cell_w x cell_h grid aligned to a shared foot anchor (default: bottom-center with
configurable --foot-margin pixels from bottom edge).

Eliminates vertical/horizontal jitter across generated pixel-art animation frames.
"""

from __future__ import annotations

import argparse
import json
import math
from collections import deque
from pathlib import Path
from typing import Any

from PIL import Image


def auto_cutout_background(img: Image.Image, tolerance: int = 58) -> Image.Image:
    """Flood-fill background connected to image border into transparent RGBA, handling JPEG fringe."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()
    assert px is not None

    corners = [px[0, 0], px[w - 1, 0], px[0, h - 1], px[w - 1, h - 1]]
    opaque_corners = [c for c in corners if c[3] > 200]
    if not opaque_corners:
        return rgba

    bg = opaque_corners[0][:3]
    is_magenta_bg = bg[0] > 180 and bg[2] > 180 and bg[1] < 80
    visited = bytearray(w * h)
    q: deque[tuple[int, int]] = deque()

    def is_bg(rgb: tuple[int, int, int]) -> bool:
        r, g, b = rgb
        if (
            abs(r - bg[0]) <= tolerance
            and abs(g - bg[1]) <= tolerance
            and abs(b - bg[2]) <= tolerance
        ):
            return True
        if is_magenta_bg:
            # Remove JPEG magenta halo pixels (high R & B, low G)
            if r > 120 and b > 120 and g < min(r, b) - 55:
                return True
        return False

    for x in range(w):
        for y in (0, h - 1):
            idx = y * w + x
            if not visited[idx] and px[x, y][3] > 0 and is_bg(px[x, y][:3]):
                visited[idx] = 1
                q.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            idx = y * w + x
            if not visited[idx] and px[x, y][3] > 0 and is_bg(px[x, y][:3]):
                visited[idx] = 1
                q.append((x, y))

    while q:
        cx, cy = q.popleft()
        px[cx, cy] = (0, 0, 0, 0)
        for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                nidx = ny * w + nx
                if not visited[nidx]:
                    c = px[nx, ny]
                    if c[3] > 0 and is_bg(c[:3]):
                        visited[nidx] = 1
                        q.append((nx, ny))

    # Also clear isolated interior magenta holes and despill magenta fringe on opaque rim
    if is_magenta_bg:
        for y in range(h):
            for x in range(w):
                r, g, b, a = px[x, y]
                if a > 0 and r > 135 and b > 135 and g < min(r, b) - 55:
                    px[x, y] = (0, 0, 0, 0)
        # 1px edge despill: darken purple/magenta tint on pixels adjacent to transparency
        for y in range(h):
            for x in range(w):
                r, g, b, a = px[x, y]
                if a == 0:
                    continue
                if r > g + 35 and b > g + 35:
                    adj_trans = False
                    for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                        if 0 <= nx < w and 0 <= ny < h and px[nx, ny][3] == 0:
                            adj_trans = True
                            break
                    if adj_trans:
                        # If very bright magenta rim, drop alpha; otherwise neutralize chroma to dark outline
                        if (r + b) > 220 and g < 100:
                            px[x, y] = (0, 0, 0, 0)
                        else:
                            lum = max(12, min(r, g, b))
                            px[x, y] = (lum, lum, lum, a)
    return rgba


def threshold_alpha(img: Image.Image, threshold: int) -> Image.Image:
    rgba = img.convert("RGBA")
    r, g, b, a = rgba.split()
    a = a.point(lambda v: 255 if v >= threshold else 0)
    return Image.merge("RGBA", (r, g, b, a))


def compute_foot_center_x(cropped: Image.Image) -> float:
    """Compute horizontal center of mass of the bottom 25% of opaque pixels (foot contact)."""
    w, h = cropped.size
    if w == 0 or h == 0:
        return w / 2.0
    a = cropped.getchannel("A")
    px = a.load()
    assert px is not None
    y_start = max(0, int(h * 0.75))
    xs: list[int] = []
    for y in range(y_start, h):
        for x in range(w):
            if px[x, y] > 0:
                xs.append(x)
    if not xs:
        return w / 2.0
    return (min(xs) + max(xs)) / 2.0


def _find_contiguous_spans(occupied: list[bool], min_gap: int = 8) -> list[tuple[int, int]]:
    """Find contiguous non-empty spans along an axis, bridging tiny interior gaps."""
    spans: list[tuple[int, int]] = []
    start: int | None = None
    for i, occ in enumerate(occupied):
        if occ and start is None:
            start = i
        elif not occ and start is not None:
            spans.append((start, i))
            start = None
    if start is not None:
        spans.append((start, len(occupied)))
    # Merge spans separated by tiny gaps (e.g. floating sparks/censer near a character)
    merged: list[tuple[int, int]] = []
    for s, e in spans:
        if merged and s - merged[-1][1] <= min_gap:
            merged[-1] = (merged[-1][0], e)
        else:
            merged.append((s, e))
    return merged


def load_frames_from_sheet(
    sheet_path: Path,
    in_cols: int,
    in_rows: int,
    *,
    auto_cutout: bool = False,
    alpha_threshold: int = 128,
) -> list[Image.Image]:
    img = Image.open(sheet_path).convert("RGBA")
    if auto_cutout:
        img = auto_cutout_background(img)
    if alpha_threshold > 0:
        img = threshold_alpha(img, alpha_threshold)

    sw, sh = img.size
    a_px = img.getchannel("A").load()
    assert a_px is not None

    # First try transparent-gutter segmentation per row so uneven sprite spacing never bleeds across cells
    row_occ = [any(a_px[x, y] > 0 for x in range(sw)) for y in range(sh)]
    row_spans = _find_contiguous_spans(row_occ, min_gap=max(6, sh // 40))
    if len(row_spans) != in_rows:
        ch = sh / float(in_rows)
        row_spans = [(round(r * ch), round((r + 1) * ch)) for r in range(in_rows)]

    frames: list[Image.Image] = []
    for y0, y1 in row_spans:
        col_occ = [any(a_px[x, y] > 0 for y in range(y0, y1)) for x in range(sw)]
        # Dynamically widen merge gap until we match expected in_cols (if possible)
        col_spans = _find_contiguous_spans(col_occ, min_gap=max(8, sw // 45))
        if len(col_spans) > in_cols:
            # Merge closest pairs until len == in_cols
            while len(col_spans) > in_cols:
                best_i = min(
                    range(len(col_spans) - 1),
                    key=lambda i: col_spans[i + 1][0] - col_spans[i][1],
                )
                col_spans[best_i : best_i + 2] = [(col_spans[best_i][0], col_spans[best_i + 1][1])]
        if len(col_spans) == in_cols:
            for x0, x1 in col_spans:
                frames.append(img.crop((x0, y0, x1, y1)))
        else:
            cw = sw / float(in_cols)
            for col in range(in_cols):
                frames.append(img.crop((round(col * cw), y0, round((col + 1) * cw), y1)))
    return frames


def pack_frames(
    frames: list[Image.Image],
    *,
    cell_w: int,
    cell_h: int,
    cols: int,
    foot_margin: int = 2,
    target_content_h: int | None = None,
    alpha_threshold: int = 128,
    auto_cutout: bool = False,
    align_mode: str = "foot",
) -> tuple[Image.Image, dict[str, Any]]:
    if not frames:
        raise ValueError("No input frames provided.")

    rows = math.ceil(len(frames) / float(cols))
    out = Image.new("RGBA", (cols * cell_w, rows * cell_h), (0, 0, 0, 0))

    anchor_x = cell_w // 2
    anchor_y = cell_h - foot_margin
    frame_meta: list[dict[str, Any]] = []

    # Pre-clean and crop every frame first so we compute one uniform scale across the whole sheet
    # (prevents poses with raised swords/censers from shrinking the character relative to idle).
    cleaned_crops: list[Image.Image | None] = []
    for raw_frame in frames:
        fr = raw_frame.convert("RGBA")
        if auto_cutout:
            fr = auto_cutout_background(fr)
        if alpha_threshold > 0:
            fr = threshold_alpha(fr, alpha_threshold)
        bbox = fr.getbbox()
        cleaned_crops.append(fr.crop(bbox) if bbox is not None else None)

    non_empty = [c for c in cleaned_crops if c is not None]
    ref_h = non_empty[0].size[1] if non_empty else 1
    max_w = max(1, cell_w - 2)
    max_h = max(1, cell_h - foot_margin - 1)
    uniform_scale = (target_content_h / float(ref_h)) if (target_content_h is not None and ref_h > 0) else 1.0
    # Ensure even the largest pose fits cleanly inside the cell without clipping
    for c in non_empty:
        cw, ch = c.size
        if cw * uniform_scale > max_w:
            uniform_scale = min(uniform_scale, max_w / float(cw))
        if ch * uniform_scale > max_h:
            uniform_scale = min(uniform_scale, max_h / float(ch))

    for idx, cropped in enumerate(cleaned_crops):
        col = idx % cols
        row = idx // cols
        cell_x0 = col * cell_w
        cell_y0 = row * cell_h

        if cropped is None:
            frame_meta.append(
                {
                    "index": idx,
                    "col": col,
                    "row": row,
                    "empty": True,
                    "content_bbox": [0, 0, 0, 0],
                    "anchor": [anchor_x, anchor_y],
                }
            )
            continue

        cw, ch = cropped.size
        scale = uniform_scale

        if abs(scale - 1.0) > 1e-4:
            nw = max(1, round(cw * scale))
            nh = max(1, round(ch * scale))
            cropped = cropped.resize((nw, nh), Image.Resampling.NEAREST)
            cw, ch = cropped.size

        if align_mode == "foot":
            foot_cx = compute_foot_center_x(cropped)
            local_x = round(anchor_x - foot_cx)
            local_y = anchor_y - ch
        else:
            local_x = (cell_w - cw) // 2
            local_y = (cell_h - ch) // 2

        # Clamp strictly inside cell so neighboring frames never bleed
        local_x = max(0, min(cell_w - cw, local_x))
        local_y = max(0, min(cell_h - ch, local_y))

        out.alpha_composite(cropped, (cell_x0 + local_x, cell_y0 + local_y))
        frame_meta.append(
            {
                "index": idx,
                "col": col,
                "row": row,
                "empty": False,
                "content_bbox": [local_x, local_y, cw, ch],
                "anchor": [anchor_x, anchor_y],
            }
        )

    report = {
        "cell_width": cell_w,
        "cell_height": cell_h,
        "columns": cols,
        "rows": rows,
        "frame_count": len(frames),
        "anchor": [anchor_x, anchor_y],
        "foot_margin": foot_margin,
        "frames": frame_meta,
    }
    return out, report


def main() -> int:
    parser = argparse.ArgumentParser(description="Align and pack pixel-art frames onto an exact foot-anchored grid.")
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--frames", nargs="+", type=Path, help="Ordered list of input frame PNG files")
    src.add_argument("--input-dir", type=Path, help="Directory of sorted frame PNG files")
    src.add_argument("--sheet", type=Path, help="Existing rough grid sprite sheet PNG to re-align")

    parser.add_argument("--in-cols", type=int, default=4, help="Input sheet columns (for --sheet)")
    parser.add_argument("--in-rows", type=int, default=1, help="Input sheet rows (for --sheet)")
    parser.add_argument("--cell-w", type=int, default=32, help="Output cell width in pixels")
    parser.add_argument("--cell-h", type=int, default=32, help="Output cell height in pixels")
    parser.add_argument("--cols", type=int, default=4, help="Output columns per row")
    parser.add_argument("--foot-margin", type=int, default=2, help="Pixels between foot anchor and bottom of cell")
    parser.add_argument("--target-height", type=int, default=None, help="Optional normalized sprite height in pixels")
    parser.add_argument("--alpha-threshold", type=int, default=128, help="Binary alpha cutoff (0 disables)")
    parser.add_argument("--auto-cutout-bg", action="store_true", help="Flood-fill opaque border matte to transparent")
    parser.add_argument("--align", choices=("foot", "center"), default="foot", help="Alignment mode")
    parser.add_argument("--output", "-o", type=Path, required=True, help="Output packed sprite sheet PNG path")
    parser.add_argument("--manifest", type=Path, default=None, help="Optional JSON alignment report output path")

    args = parser.parse_args()

    if args.frames:
        frames = [Image.open(p).convert("RGBA") for p in args.frames]
    elif args.input_dir:
        paths = sorted(p for p in args.input_dir.iterdir() if p.is_file() and p.suffix.lower() == ".png")
        frames = [Image.open(p).convert("RGBA") for p in paths]
    else:
        frames = load_frames_from_sheet(
            args.sheet,
            args.in_cols,
            args.in_rows,
            auto_cutout=args.auto_cutout_bg,
            alpha_threshold=args.alpha_threshold,
        )

    packed, report = pack_frames(
        frames,
        cell_w=args.cell_w,
        cell_h=args.cell_h,
        cols=args.cols,
        foot_margin=args.foot_margin,
        target_content_h=args.target_height,
        alpha_threshold=args.alpha_threshold,
        auto_cutout=False if args.sheet else args.auto_cutout_bg,
        align_mode=args.align,
    )

    args.output.parent.mkdir(parents=True, exist_ok=True)
    packed.save(args.output, format="PNG")
    if args.manifest:
        args.manifest.parent.mkdir(parents=True, exist_ok=True)
        args.manifest.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    print(
        f"Packed {report['frame_count']} frames into {args.output} "
        f"({packed.width}x{packed.height}, cell={args.cell_w}x{args.cell_h}, "
        f"anchor={report['anchor'][0]},{report['anchor'][1]})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
