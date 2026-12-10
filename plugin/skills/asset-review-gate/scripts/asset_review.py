#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Cross-project Visual, 3D & Audio Asset Review Board with persistent JSON ledger.

Supports scanning project assets (2D textures/UI/icons, 3D gltf/glb, audio ogg/wav/mp3)
plus optional staging directories (e.g., multi-seed _c1/_c2 candidates), auto-linking
high-res raw archives, SHA-256 hash change detection (auto 're-review'), reference
counting, a local dark-mode HTTP triage UI, and agent-readable redo/edit summaries.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import mimetypes
import os
import re
import shutil
import struct
import subprocess
import sys
import threading
import urllib.parse
import wave
import webbrowser
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from PIL import Image

LEDGER_VERSION = 1

IMAGE_EXTS = {".png", ".webp", ".jpg", ".jpeg"}
AUDIO_EXTS = {".ogg", ".wav", ".mp3", ".flac"}
MODEL_EXTS = {".gltf", ".glb"}
IGNORED_SUFFIXES = (".import", ".uid")
IGNORED_NAMES = {".DS_Store", "Thumbs.db", "CREDITS.md"}

VALID_STATUSES = ("unreviewed", "approved", "edit", "redo", "re-review", "deferred")

REF_SCAN_DIRS = ("resources", "scenes", "scripts", "src", "data", "prefabs")
REF_SCAN_EXTS = {".tscn", ".tres", ".gd", ".cs", ".json", ".toml", ".yaml", ".yml", ".gdshader", ".bbmodel"}

CANDIDATE_RE = re.compile(r"^(?P<stem>.+?)_c(?P<idx>\d+)$", re.IGNORECASE)
GLTF_COMPANION_RE = re.compile(r"^(?P<stem>.+?)_\d+$")


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def default_ledger_path(project_root: Path) -> Path:
    docs_dir = project_root / "docs"
    if docs_dir.is_dir():
        return docs_dir / "asset_review.json"
    return project_root / ".asset_review.json"


def load_ledger(ledger_path: Path) -> dict[str, Any]:
    if ledger_path.is_file():
        try:
            data = json.loads(ledger_path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("assets"), dict):
                data.setdefault("tool_feedback", "")
                return data
        except json.JSONDecodeError:
            pass
    return {
        "version": LEDGER_VERSION,
        "updated_at": utc_now_iso(),
        "tool_feedback": "",
        "assets": {},
    }


def save_ledger(ledger_path: Path, ledger: dict[str, Any]) -> None:
    ledger_path.parent.mkdir(parents=True, exist_ok=True)
    ledger["version"] = LEDGER_VERSION
    ledger["updated_at"] = utc_now_iso()
    sorted_assets = dict(sorted(ledger.get("assets", {}).items()))
    payload = {
        "version": LEDGER_VERSION,
        "updated_at": ledger["updated_at"],
        "tool_feedback": str(ledger.get("tool_feedback") or ""),
        "assets": sorted_assets,
    }
    tmp_path = ledger_path.with_suffix(ledger_path.suffix + ".tmp")
    tmp_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp_path, ledger_path)


def _git_changed_relpaths(project_root: Path) -> set[str]:
    try:
        proc = subprocess.run(
            ["git", "-C", str(project_root), "status", "--porcelain"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return set()
    if proc.returncode != 0:
        return set()
    changed: set[str] = set()
    for line in proc.stdout.splitlines():
        if len(line) < 4:
            continue
        raw = line[3:].strip()
        if " -> " in raw:
            raw = raw.split(" -> ", 1)[1].strip()
        raw = raw.strip('"')
        if raw:
            changed.add(raw.replace("\\", "/"))
    return changed


def _build_reference_counts(project_root: Path, filenames: set[str]) -> dict[str, list[str]]:
    """Scan project text files once and return sample referencing paths per asset basename."""
    refs: dict[str, list[str]] = {name: [] for name in filenames}
    if not filenames:
        return refs
    pattern = re.compile("|".join(re.escape(name) for name in sorted(filenames, key=len, reverse=True)))
    for sub in REF_SCAN_DIRS:
        base = project_root / sub
        if not base.is_dir():
            continue
        for p in base.rglob("*"):
            if not p.is_file() or p.suffix.lower() not in REF_SCAN_EXTS:
                continue
            try:
                text = p.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            rel = p.relative_to(project_root).as_posix()
            found = set(pattern.findall(text))
            for name in found:
                bucket = refs.get(name)
                if bucket is not None and len(bucket) < 8:
                    bucket.append(rel)
    return refs


def _inspect_image_meta(path: Path) -> dict[str, Any]:
    meta: dict[str, Any] = {"size_bytes": path.stat().st_size}
    try:
        with Image.open(path) as img:
            meta["width"], meta["height"] = img.size
            meta["mode"] = img.mode
            has_alpha = False
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                rgba = img.convert("RGBA")
                a_min, _ = rgba.getchannel("A").getextrema()
                has_alpha = a_min < 255
            meta["has_alpha"] = has_alpha
            colors = img.getcolors(maxcolors=512)
            meta["colors"] = len(colors) if colors is not None else 512
    except Exception as exc:  # noqa: BLE001
        meta["error"] = str(exc)
    return meta


def parse_gltf_metadata(gltf_path: Path, assets_dir: Path) -> dict[str, Any]:
    """Parse triangle count, node count, companion textures, and .bbmodel source from .gltf."""
    meta: dict[str, Any] = {
        "size_bytes": gltf_path.stat().st_size,
        "triangles": 0,
        "nodes": 0,
        "textures": [],
        "embedded_textures": [],
        "has_bbmodel": (gltf_path.parent / "src" / f"{gltf_path.stem}.bbmodel").is_file(),
    }
    if gltf_path.suffix.lower() != ".gltf":
        return meta
    try:
        data = json.loads(gltf_path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        meta["error"] = str(exc)
        return meta

    meta["nodes"] = len(data.get("nodes", []))
    accessors = data.get("accessors", [])
    tris = 0
    for mesh in data.get("meshes", []):
        for prim in mesh.get("primitives", []):
            idx_acc = prim.get("indices")
            if isinstance(idx_acc, int) and 0 <= idx_acc < len(accessors):
                tris += int(accessors[idx_acc].get("count", 0)) // 3
            else:
                pos_acc = prim.get("attributes", {}).get("POSITION")
                if isinstance(pos_acc, int) and 0 <= pos_acc < len(accessors):
                    tris += int(accessors[pos_acc].get("count", 0)) // 3
    meta["triangles"] = tris

    companion_rels: list[str] = []
    embedded_uris: list[str] = []
    for img in data.get("images", []):
        uri = str(img.get("uri", ""))
        if uri.startswith("data:image/"):
            embedded_uris.append(uri)
        elif uri:
            tex_path = (gltf_path.parent / uri).resolve()
            if tex_path.is_file():
                try:
                    companion_rels.append(tex_path.relative_to(assets_dir.resolve()).as_posix())
                except ValueError:
                    pass
    meta["textures"] = companion_rels
    meta["embedded_textures"] = embedded_uris[:8]
    return meta


def _find_ffprobe() -> str | None:
    return shutil.which("ffprobe")


def _find_ffmpeg() -> str | None:
    return shutil.which("ffmpeg")


def _probe_audio_meta(audio_path: Path) -> dict[str, Any]:
    meta: dict[str, Any] = {
        "size_bytes": audio_path.stat().st_size,
        "duration_sec": None,
        "sample_rate": None,
        "channels": None,
        "peak_db": None,
    }
    if audio_path.suffix.lower() == ".wav":
        try:
            with wave.open(str(audio_path), "rb") as wf:
                sr = wf.getframerate()
                frames = wf.getnframes()
                ch = wf.getnchannels()
                meta["sample_rate"] = sr
                meta["channels"] = ch
                meta["duration_sec"] = round(frames / float(sr), 3) if sr > 0 else 0.0
                sw = wf.getsampwidth()
                if sw == 2 and frames > 0:
                    raw = wf.readframes(min(frames, sr * 60))
                    samples = struct.unpack(f"<{len(raw) // 2}h", raw)
                    peak = max((abs(s) for s in samples), default=0)
                    meta["peak_db"] = round(20.0 * math.log10(peak / 32768.0), 1) if peak > 0 else -96.0
            return meta
        except Exception:  # noqa: BLE001
            pass

    ffprobe = _find_ffprobe()
    if ffprobe:
        try:
            proc = subprocess.run(
                [
                    ffprobe,
                    "-v",
                    "error",
                    "-select_streams",
                    "a:0",
                    "-show_entries",
                    "stream=sample_rate,channels,duration:format=duration",
                    "-of",
                    "json",
                    str(audio_path),
                ],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                info = json.loads(proc.stdout)
                streams = info.get("streams") or []
                stream = streams[0] if streams else {}
                fmt = info.get("format") or {}
                dur = stream.get("duration") or fmt.get("duration")
                if dur is not None:
                    meta["duration_sec"] = round(float(dur), 3)
                if stream.get("sample_rate"):
                    meta["sample_rate"] = int(stream["sample_rate"])
                if stream.get("channels"):
                    meta["channels"] = int(stream["channels"])
        except Exception:  # noqa: BLE001
            pass
    return meta


def extract_waveform(audio_path: Path, bins: int = 120) -> dict[str, Any]:
    """Return normalized waveform peak bins (0..1) + duration/peak_db/sample_rate/channels."""
    meta = _probe_audio_meta(audio_path)
    samples: list[int] = []
    ffmpeg = _find_ffmpeg()

    if ffmpeg:
        try:
            proc = subprocess.run(
                [
                    ffmpeg,
                    "-v",
                    "error",
                    "-i",
                    str(audio_path),
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-f",
                    "s16le",
                    "-",
                ],
                capture_output=True,
                timeout=12,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout:
                n = len(proc.stdout) // 2
                samples = list(struct.unpack(f"<{n}h", proc.stdout[: n * 2]))
                if meta["duration_sec"] is None:
                    meta["duration_sec"] = round(n / 16000.0, 3)
        except Exception:  # noqa: BLE001
            samples = []
    elif audio_path.suffix.lower() == ".wav":
        try:
            with wave.open(str(audio_path), "rb") as wf:
                if wf.getsampwidth() == 2:
                    raw = wf.readframes(wf.getnframes())
                    n = len(raw) // 2
                    samples = list(struct.unpack(f"<{n}h", raw[: n * 2]))
        except Exception:  # noqa: BLE001
            samples = []

    if not samples:
        return {**meta, "bins": [0.0] * bins}

    peak_abs = max((abs(s) for s in samples), default=0)
    peak_db = round(20.0 * math.log10(peak_abs / 32768.0), 1) if peak_abs > 0 else -96.0
    meta["peak_db"] = peak_db

    out_bins: list[float] = []
    total = len(samples)
    for i in range(bins):
        start = (i * total) // bins
        end = max(start + 1, ((i + 1) * total) // bins)
        chunk = samples[start:end]
        b_peak = max((abs(s) for s in chunk), default=0)
        out_bins.append(round(min(1.0, b_peak / 32768.0), 4))

    return {**meta, "bins": out_bins}


def _resolve_raw_rel(asset_path: Path, modality: str, raw_dir: Path | None) -> str | None:
    if raw_dir is None or not raw_dir.is_dir():
        return None
    stem = asset_path.stem
    candidates: list[Path] = []
    if modality == "visual":
        candidates.extend([raw_dir / f"{stem}_raw.png", raw_dir / f"{stem}.png"])
    elif modality == "audio":
        candidates.extend(
            [
                raw_dir / "audio" / "sfx" / f"{stem}.wav",
                raw_dir / "audio" / "music" / f"{stem}.wav",
                raw_dir / f"{stem}.wav",
            ]
        )
    for cand in candidates:
        if cand.is_file():
            return cand.relative_to(raw_dir).as_posix()
    return None


def _is_gltf_companion_texture(img_path: Path, gltf_stems: set[str]) -> bool:
    m = GLTF_COMPANION_RE.match(img_path.stem)
    if not m:
        return False
    return (img_path.parent.as_posix(), m.group("stem")) in {
        (p_dir, stem) for p_dir, stem in gltf_stems
    }


def _scan_staging_candidates(staging_dir: Path) -> list[dict[str, Any]]:
    """Group multi-seed _c1/_c2 candidates (audio or image) in a staging directory."""
    if not staging_dir.is_dir():
        return []
    grouped: dict[str, dict[str, Any]] = {}
    raw_sub = staging_dir / "raw"

    for p in sorted(staging_dir.rglob("*")):
        if not p.is_file():
            continue
        if p.name in IGNORED_NAMES or p.name.endswith(IGNORED_SUFFIXES):
            continue
        if raw_sub.is_dir() and p.resolve().is_relative_to(raw_sub.resolve()):
            continue
        ext = p.suffix.lower()
        if ext in AUDIO_EXTS:
            sub_mod = "audio"
        elif ext in IMAGE_EXTS:
            sub_mod = "visual"
        else:
            continue

        m = CANDIDATE_RE.match(p.stem)
        base_stem = m.group("stem") if m else p.stem
        label = f"c{m.group('idx')}" if m else "c1"
        rel = p.relative_to(staging_dir).as_posix()
        key = f"staging/{base_stem}"

        raw_rel: str | None = None
        if raw_sub.is_dir():
            for r_ext in (".wav", ".png"):
                rc = raw_sub / f"{p.stem}{r_ext}"
                if rc.is_file():
                    raw_rel = rc.relative_to(staging_dir).as_posix()
                    break

        entry = grouped.setdefault(
            key,
            {
                "key": key,
                "name": base_stem,
                "modality": "staging",
                "sub_modality": sub_mod,
                "folder": "staging",
                "slot": "staging",
                "rel": rel,
                "raw_rel": raw_rel,
                "is_new_or_changed": True,
                "ref_count": 0,
                "refs": [],
                "candidates": [],
                "meta": {},
                "sha256_parts": [],
            },
        )
        cand_meta = _inspect_image_meta(p) if sub_mod == "visual" else _probe_audio_meta(p)
        entry["candidates"].append(
            {
                "label": label,
                "rel": rel,
                "raw_rel": raw_rel,
                "filename": p.name,
                "meta": cand_meta,
            }
        )
        entry["sha256_parts"].append(f"{label}:{sha256_file(p)}")

    out: list[dict[str, Any]] = []
    for entry in grouped.values():
        entry["candidates"].sort(key=lambda c: c["label"])
        entry["rel"] = entry["candidates"][0]["rel"]
        entry["raw_rel"] = entry["candidates"][0]["raw_rel"]
        entry["meta"] = entry["candidates"][0]["meta"]
        entry["sha256"] = hashlib.sha256("|".join(sorted(entry.pop("sha256_parts"))).encode("utf-8")).hexdigest()
        out.append(entry)
    return sorted(out, key=lambda item: item["key"])


def scan_assets(
    *,
    project_root: Path,
    assets_dir: Path,
    ledger_path: Path,
    raw_dir: Path | None = None,
    staging_dir: Path | None = None,
    scope: str = "all",
    persist: bool = True,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Scan assets, update ledger hashes (auto-flipping modified files to 're-review'), and return merged list."""
    project_root = project_root.resolve()
    assets_dir = assets_dir.resolve()
    raw_dir_res = raw_dir.resolve() if raw_dir and raw_dir.is_dir() else None
    staging_res = staging_dir.resolve() if staging_dir and staging_dir.is_dir() else None

    ledger = load_ledger(ledger_path)
    ledger_assets: dict[str, dict[str, Any]] = ledger.setdefault("assets", {})
    changed_paths = _git_changed_relpaths(project_root)

    # First identify all .gltf models so their numbered companion textures stay grouped inside the model row
    gltf_pairs: set[tuple[str, str]] = set()
    discovered_files: list[tuple[str, Path]] = []
    if assets_dir.is_dir():
        for p in sorted(assets_dir.rglob("*")):
            if not p.is_file():
                continue
            if staging_res is not None and p.resolve().is_relative_to(staging_res):
                continue
            if p.name in IGNORED_NAMES or p.name.endswith(IGNORED_SUFFIXES):
                continue
            ext = p.suffix.lower()
            if ext in MODEL_EXTS:
                gltf_pairs.add((p.parent.as_posix(), p.stem))
                discovered_files.append(("models", p))
            elif ext in AUDIO_EXTS:
                discovered_files.append(("audio", p))
            elif ext in IMAGE_EXTS:
                discovered_files.append(("visual", p))

    filtered_files: list[tuple[str, Path]] = []
    for modality, p in discovered_files:
        if modality == "visual" and _is_gltf_companion_texture(p, gltf_pairs):
            continue
        filtered_files.append((modality, p))

    basenames = {p.name for _, p in filtered_files}
    ref_map = _build_reference_counts(project_root, basenames)

    items: list[dict[str, Any]] = []
    for modality, p in filtered_files:
        rel_from_root = p.relative_to(project_root).as_posix()
        rel_from_assets = p.relative_to(assets_dir).as_posix()
        folder = Path(rel_from_assets).parent.as_posix()
        if folder == ".":
            folder = assets_dir.name
        key = rel_from_root

        file_hash = sha256_file(p)
        existing = ledger_assets.get(key)
        is_cached_audio = (
            existing is not None
            and modality == "audio"
            and existing.get("sha256") == file_hash
            and isinstance(existing.get("cached_meta"), dict)
        )

        if modality == "visual":
            meta = _inspect_image_meta(p)
        elif modality == "models":
            meta = parse_gltf_metadata(p, assets_dir)
        else:
            meta = dict(existing["cached_meta"]) if is_cached_audio else _probe_audio_meta(p)

        raw_rel = _resolve_raw_rel(p, modality, raw_dir_res)
        refs = ref_map.get(p.name, [])
        is_changed = rel_from_root in changed_paths

        rec = _sync_ledger_record(ledger_assets, key, file_hash, modality, meta if modality == "audio" else None)

        warnings: list[str] = []
        if len(refs) == 0:
            warnings.append("unused")
        if modality == "visual":
            if "ui/items" in folder and not meta.get("has_alpha", False):
                warnings.append("opaque-icon")
        elif modality == "audio":
            dur = meta.get("duration_sec")
            peak = meta.get("peak_db")
            if p.stem.startswith("ui_") and dur is not None and dur > 0.25:
                warnings.append("long-ui")
            if peak is not None and peak < -35.0:
                warnings.append("low-peak")
            if p.suffix.lower() == ".wav":
                warnings.append("wav-uncompressed")

        items.append(
            {
                "key": key,
                "name": p.name,
                "stem": p.stem,
                "modality": modality,
                "sub_modality": modality,
                "folder": folder,
                "slot": "asset",
                "rel": rel_from_assets,
                "raw_rel": raw_rel,
                "sha256": file_hash,
                "is_new_or_changed": is_changed,
                "ref_count": len(refs),
                "refs": refs,
                "warnings": warnings,
                "meta": meta,
                "candidates": [],
                "status": rec["status"],
                "tags": rec["tags"],
                "note": rec["note"],
                "target_tier": rec["target_tier"],
                "winner_candidate": rec.get("winner_candidate"),
                "previous_notes": rec.get("previous_notes", []),
                "updated_at": rec.get("updated_at", ""),
            }
        )

    if staging_res is not None:
        for st in _scan_staging_candidates(staging_res):
            rec = _sync_ledger_record(ledger_assets, st["key"], st["sha256"], "staging", None)
            st.update(
                {
                    "stem": st["name"],
                    "warnings": [],
                    "status": rec["status"],
                    "tags": rec["tags"],
                    "note": rec["note"],
                    "target_tier": rec["target_tier"],
                    "winner_candidate": rec.get("winner_candidate"),
                    "previous_notes": rec.get("previous_notes", []),
                    "updated_at": rec.get("updated_at", ""),
                }
            )
            items.append(st)

    # Prune deleted files from ledger only if they were never triaged (preserve history for triaged/archived items? No, remove deleted unreviewed)
    live_keys = {it["key"] for it in items}
    for k in list(ledger_assets.keys()):
        if k not in live_keys and ledger_assets[k].get("status") == "unreviewed":
            del ledger_assets[k]

    if persist:
        save_ledger(ledger_path, ledger)

    if scope == "changed":
        items = [it for it in items if it["is_new_or_changed"] or it["status"] in ("redo", "edit", "re-review")]
    elif scope in ("visual", "audio", "models", "staging"):
        items = [it for it in items if it["modality"] == scope]

    return ledger, items


def _sync_ledger_record(
    ledger_assets: dict[str, dict[str, Any]],
    key: str,
    file_hash: str,
    modality: str,
    cached_audio_meta: dict[str, Any] | None,
) -> dict[str, Any]:
    existing = ledger_assets.get(key)
    if existing is None:
        rec: dict[str, Any] = {
            "sha256": file_hash,
            "modality": modality,
            "status": "unreviewed",
            "tags": [],
            "note": "",
            "target_tier": "",
            "winner_candidate": None,
            "previous_notes": [],
            "updated_at": utc_now_iso(),
        }
        if cached_audio_meta is not None:
            rec["cached_meta"] = cached_audio_meta
        ledger_assets[key] = rec
        return rec

    old_hash = existing.get("sha256")
    if old_hash and old_hash != file_hash:
        old_status = existing.get("status", "unreviewed")
        if old_status in ("approved", "edit", "redo"):
            prev = list(existing.get("previous_notes") or [])
            if existing.get("note") or existing.get("tags") or old_status in ("edit", "redo"):
                prev.append(
                    {
                        "status": old_status,
                        "tags": list(existing.get("tags") or []),
                        "note": str(existing.get("note") or ""),
                        "target_tier": str(existing.get("target_tier") or ""),
                        "updated_at": str(existing.get("updated_at") or ""),
                    }
                )
            existing["previous_notes"] = prev[-5:]
            existing["status"] = "re-review"
            existing["updated_at"] = utc_now_iso()
    existing["sha256"] = file_hash
    existing["modality"] = modality
    if cached_audio_meta is not None:
        existing["cached_meta"] = cached_audio_meta
    return existing


def apply_verdict(
    ledger: dict[str, Any],
    key: str,
    *,
    status: str | None = None,
    tags: list[str] | None = None,
    note: str | None = None,
    target_tier: str | None = None,
    winner_candidate: str | None = None,
) -> dict[str, Any]:
    assets = ledger.setdefault("assets", {})
    rec = assets.setdefault(
        key,
        {
            "sha256": "",
            "modality": "visual",
            "status": "unreviewed",
            "tags": [],
            "note": "",
            "target_tier": "",
            "winner_candidate": None,
            "previous_notes": [],
            "updated_at": utc_now_iso(),
        },
    )
    if status is not None:
        if status not in VALID_STATUSES:
            raise ValueError(f"Invalid status '{status}'. Expected one of: {VALID_STATUSES}")
        rec["status"] = status
    if tags is not None:
        rec["tags"] = sorted({str(t).strip() for t in tags if str(t).strip()})
    if note is not None:
        rec["note"] = str(note)
    if target_tier is not None:
        rec["target_tier"] = str(target_tier)
    if winner_candidate is not None:
        rec["winner_candidate"] = str(winner_candidate) if winner_candidate else None
    rec["updated_at"] = utc_now_iso()
    return rec


def resolve_safe_file(slot: str, rel: str, roots: dict[str, Path | None]) -> Path:
    """Resolve a requested relative file strictly inside its allowlisted root directory."""
    if not rel or "\x00" in rel:
        raise PermissionError("Empty or invalid relative path.")
    root = roots.get(slot)
    if root is None or not root.is_dir():
        raise FileNotFoundError(f"Root directory for slot '{slot}' is not configured.")
    root_res = root.resolve()
    candidate = (root_res / rel).resolve()
    if not candidate.is_relative_to(root_res):
        raise PermissionError(f"Path traversal denied: {rel}")
    if not candidate.is_file():
        raise FileNotFoundError(f"File not found: {rel}")
    return candidate


def format_summary(
    items: list[dict[str, Any]],
    *,
    statuses: set[str],
    fmt: str = "table",
    tool_feedback: str = "",
) -> str:
    matched = [it for it in items if it.get("status") in statuses]
    fb = str(tool_feedback or "").strip()
    if fmt == "json":
        payload = [
            {
                "key": it["key"],
                "modality": it["modality"],
                "status": it["status"],
                "target_tier": it.get("target_tier", ""),
                "tags": it.get("tags", []),
                "note": it.get("note", ""),
                "raw_rel": it.get("raw_rel"),
                "winner_candidate": it.get("winner_candidate"),
                "warnings": it.get("warnings", []),
                "ref_count": it.get("ref_count", 0),
            }
            for it in matched
        ]
        return json.dumps({"count": len(payload), "tool_feedback": fb, "items": payload}, indent=2)

    if fmt == "markdown":
        lines: list[str] = []
        if fb:
            lines.extend(["### Review Tool Feedback", fb, ""])
        if not matched:
            lines.append("No assets match the requested status filter.")
            return "\n".join(lines)
        lines.extend([f"### Asset Review Queue ({len(matched)} items)", ""])
        lines.append("| Asset | Modality | Status | Tier | Tags | Note |")
        lines.append("|---|---|---|---|---|---|")
        for it in matched:
            tags_s = ", ".join(it.get("tags", [])) or "—"
            note_s = (it.get("note") or "—").replace("|", "\\|").replace("\n", " ")
            tier_s = it.get("target_tier") or "—"
            if it.get("winner_candidate"):
                note_s = f"[Winner: {it['winner_candidate']}] {note_s}".strip()
            lines.append(
                f"| `{it['key']}` | {it['modality']} | **{it['status']}** | {tier_s} | {tags_s} | {note_s} |"
            )
        return "\n".join(lines)

    # Compact CLI table
    rows: list[str] = []
    if fb:
        rows.append(f"Tool feedback: {fb}")
    if not matched:
        rows.append("No matching assets.")
        return "\n".join(rows)
    rows.append(f"Matched {len(matched)} asset(s):")
    for it in matched:
        tags_s = ",".join(it.get("tags", []))
        tier_s = it.get("target_tier") or "-"
        note_s = (it.get("note") or "").replace("\n", " ")
        rows.append(
            f"  [{it['status']:9s}] ({it['modality']:6s} | {tier_s:10s}) {it['key']}"
            + (f"  tags=[{tags_s}]" if tags_s else "")
            + (f"  note={note_s!r}" if note_s else "")
        )
    return "\n".join(rows)


class ReviewAppState:
    def __init__(
        self,
        *,
        project_root: Path,
        assets_dir: Path,
        ledger_path: Path,
        raw_dir: Path | None,
        staging_dir: Path | None,
        default_scope: str = "all",
    ) -> None:
        self.project_root = project_root.resolve()
        self.assets_dir = assets_dir.resolve()
        self.ledger_path = ledger_path.resolve()
        self.raw_dir = raw_dir.resolve() if raw_dir and raw_dir.is_dir() else None
        self.staging_dir = staging_dir.resolve() if staging_dir and staging_dir.is_dir() else None
        self.default_scope = default_scope
        self.lock = threading.Lock()
        self.waveform_cache: dict[tuple[str, int], dict[str, Any]] = {}
        self.ledger: dict[str, Any] = {}
        self.items: list[dict[str, Any]] = []
        self.rescan()

    @property
    def roots(self) -> dict[str, Path | None]:
        return {
            "asset": self.assets_dir,
            "raw": self.raw_dir,
            "staging": self.staging_dir,
        }

    def rescan(self) -> list[dict[str, Any]]:
        with self.lock:
            self.ledger, self.items = scan_assets(
                project_root=self.project_root,
                assets_dir=self.assets_dir,
                ledger_path=self.ledger_path,
                raw_dir=self.raw_dir,
                staging_dir=self.staging_dir,
                scope="all",
                persist=True,
            )
            return self.items

    def update_verdict(self, payload: dict[str, Any]) -> dict[str, Any]:
        key = str(payload.get("key") or "")
        if not key:
            raise ValueError("Missing 'key' in verdict payload.")
        with self.lock:
            rec = apply_verdict(
                self.ledger,
                key,
                status=payload.get("status"),
                tags=payload.get("tags"),
                note=payload.get("note"),
                target_tier=payload.get("target_tier"),
                winner_candidate=payload.get("winner_candidate"),
            )
            save_ledger(self.ledger_path, self.ledger)
            for item in self.items:
                if item["key"] == key:
                    item["status"] = rec["status"]
                    item["tags"] = rec["tags"]
                    item["note"] = rec["note"]
                    item["target_tier"] = rec["target_tier"]
                    item["winner_candidate"] = rec.get("winner_candidate")
                    item["updated_at"] = rec["updated_at"]
                    break
            return rec

    def update_tool_feedback(self, text: str) -> str:
        with self.lock:
            self.ledger["tool_feedback"] = str(text)
            save_ledger(self.ledger_path, self.ledger)
            return self.ledger["tool_feedback"]

    def get_waveform(self, slot: str, rel: str) -> dict[str, Any]:
        file_path = resolve_safe_file(slot, rel, self.roots)
        mtime = file_path.stat().st_mtime_ns
        cache_key = (str(file_path), mtime)
        with self.lock:
            cached = self.waveform_cache.get(cache_key)
        if cached is not None:
            return cached
        wf = extract_waveform(file_path)
        with self.lock:
            self.waveform_cache[cache_key] = wf
        return wf


def _make_handler(state: ReviewAppState) -> type[BaseHTTPRequestHandler]:
    class ReviewHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_json(self, code: int, obj: Any) -> None:
            raw = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _send_file(self, file_path: Path) -> None:
            size = file_path.stat().st_size
            ctype, _ = mimetypes.guess_type(str(file_path))
            if not ctype:
                ext = file_path.suffix.lower()
                ctype = {
                    ".ogg": "audio/ogg",
                    ".wav": "audio/wav",
                    ".mp3": "audio/mpeg",
                    ".png": "image/png",
                    ".webp": "image/webp",
                    ".gltf": "model/gltf+json",
                    ".glb": "model/gltf-binary",
                }.get(ext, "application/octet-stream")

            range_hdr = self.headers.get("Range")
            if range_hdr and range_hdr.startswith("bytes="):
                spec = range_hdr[6:].split(",", 1)[0].strip()
                start_s, _, end_s = spec.partition("-")
                start = int(start_s) if start_s else 0
                end = int(end_s) if end_s else size - 1
                end = min(end, size - 1)
                if start < 0 or start > end or start >= size:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.end_headers()
                    return
                length = end - start + 1
                self.send_response(HTTPStatus.PARTIAL_CONTENT)
                self.send_header("Content-Type", ctype)
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                self.send_header("Content-Length", str(length))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                with file_path.open("rb") as fh:
                    fh.seek(start)
                    self.wfile.write(fh.read(length))
                return

            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            with file_path.open("rb") as fh:
                shutil.copyfileobj(fh, self.wfile)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed.query)

            if parsed.path in ("/", "/index.html"):
                body = INDEX_HTML.encode("utf-8")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
                return

            if parsed.path == "/api/assets":
                with state.lock:
                    items = list(state.items)
                    tool_fb = str(state.ledger.get("tool_feedback") or "")
                counts: dict[str, int] = {s: 0 for s in VALID_STATUSES}
                for it in items:
                    st = it.get("status", "unreviewed")
                    counts[st] = counts.get(st, 0) + 1
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "project_name": state.project_root.name,
                        "ledger_path": str(state.ledger_path),
                        "default_scope": state.default_scope,
                        "has_raw": state.raw_dir is not None,
                        "has_staging": state.staging_dir is not None,
                        "tool_feedback": tool_fb,
                        "counts": counts,
                        "assets": items,
                    },
                )
                return

            if parsed.path == "/api/file":
                slot = (qs.get("slot") or ["asset"])[0]
                rel = (qs.get("rel") or [""])[0]
                try:
                    fp = resolve_safe_file(slot, rel, state.roots)
                except PermissionError as exc:
                    self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
                    return
                except FileNotFoundError as exc:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                    return
                self._send_file(fp)
                return

            if parsed.path == "/api/waveform":
                slot = (qs.get("slot") or ["asset"])[0]
                rel = (qs.get("rel") or [""])[0]
                try:
                    wf = state.get_waveform(slot, rel)
                except PermissionError as exc:
                    self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
                    return
                except FileNotFoundError as exc:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
                    return
                self._send_json(HTTPStatus.OK, wf)
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

        def do_POST(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            length = int(self.headers.get("Content-Length") or "0")
            raw_body = self.rfile.read(length) if length > 0 else b"{}"
            try:
                payload = json.loads(raw_body.decode("utf-8"))
            except json.JSONDecodeError:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body"})
                return

            if parsed.path == "/api/verdict":
                try:
                    rec = state.update_verdict(payload)
                except ValueError as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._send_json(HTTPStatus.OK, {"ok": True, "record": rec})
                return

            if parsed.path == "/api/tool-feedback":
                fb = state.update_tool_feedback(str(payload.get("tool_feedback") or ""))
                self._send_json(HTTPStatus.OK, {"ok": True, "tool_feedback": fb})
                return

            if parsed.path == "/api/rescan":
                items = state.rescan()
                self._send_json(HTTPStatus.OK, {"ok": True, "count": len(items)})
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    return ReviewHandler


def create_server(state: ReviewAppState, host: str = "127.0.0.1", port: int = 8765) -> ThreadingHTTPServer:
    handler_cls = _make_handler(state)
    return ThreadingHTTPServer((host, port), handler_cls)


INDEX_HTML = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Asset Review Gate — Indie Game Studio</title>
<style>
  :root {
    --bg: #0b0e14;
    --panel: #131822;
    --panel2: #19202d;
    --border: #273142;
    --text: #e6ebf2;
    --muted: #8b98ab;
    --accent: #58d5c9;
    --gold: #eab354;
    --green: #3ecf8e;
    --amber: #f5a524;
    --red: #f15b6c;
    --purple: #a78bfa;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 13px; }
  body { display: flex; flex-direction: column; overflow: hidden; }
  header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 10px 16px; background: var(--panel); border-bottom: 1px solid var(--border); flex-shrink: 0;
  }
  .brand { display: flex; align-items: center; gap: 10px; }
  .brand h1 { margin: 0; font-size: 15px; font-weight: 700; letter-spacing: 0.3px; }
  .brand .pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #1e293b; color: var(--accent); border: 1px solid #2d3d55; }
  .stats { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; font-size: 12px; }
  .stat { padding: 3px 8px; border-radius: 6px; background: var(--panel2); border: 1px solid var(--border); }
  .stat b { margin-left: 4px; }
  .stat.s-approved b { color: var(--green); }
  .stat.s-edit b { color: var(--amber); }
  .stat.s-redo b { color: var(--red); }
  .stat.s-rereview b { color: var(--purple); }
  .hdr-actions { display: flex; gap: 8px; align-items: center; }
  button, select, input, textarea {
    font: inherit; color: var(--text); background: var(--panel2); border: 1px solid var(--border);
    border-radius: 6px; outline: none;
  }
  button { padding: 6px 10px; cursor: pointer; transition: background 0.12s, border-color 0.12s; }
  button:hover { border-color: #4b5d7a; background: #20293a; }
  button.primary { background: #16373a; border-color: var(--accent); color: #d8fffb; }
  button.primary:hover { background: #1c4a4e; }
  .toolbar {
    display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
    padding: 8px 16px; background: #0f131c; border-bottom: 1px solid var(--border); flex-shrink: 0;
  }
  .tabs { display: flex; gap: 4px; flex-wrap: wrap; }
  .tab { padding: 5px 10px; font-size: 12px; border-radius: 6px; background: transparent; border: 1px solid transparent; color: var(--muted); }
  .tab:hover { color: var(--text); background: var(--panel2); }
  .tab.active { background: #1d2838; color: var(--text); border-color: #3a4c68; }
  .toolbar .spacer { flex: 1; }
  .toolbar input[type="search"] { padding: 5px 10px; width: 220px; }
  .toolbar select { padding: 5px 8px; }

  .workspace { display: flex; flex: 1; min-height: 0; }
  .table-pane { flex: 1 1 56%; overflow-y: auto; border-right: 1px solid var(--border); }
  .inspector-pane { flex: 0 0 44%; max-width: 600px; min-width: 390px; overflow-y: auto; background: var(--panel); padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }

  table { width: 100%; border-collapse: collapse; }
  thead th {
    position: sticky; top: 0; z-index: 2; background: #111620; text-align: left;
    padding: 8px 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px;
    color: var(--muted); border-bottom: 1px solid var(--border);
  }
  tbody tr { border-bottom: 1px solid #18202c; cursor: pointer; }
  tbody tr:hover { background: #141b27; }
  tbody tr.selected { background: #182636; outline: 1px solid #2e6b77; outline-offset: -1px; }
  td { padding: 7px 10px; vertical-align: middle; }
  .thumb-cell { width: 54px; }
  .thumb-box {
    width: 42px; height: 42px; border-radius: 5px; border: 1px solid #2b3648;
    display: flex; align-items: center; justify-content: center; overflow: hidden;
    background-image: linear-gradient(45deg, #1b222e 25%, transparent 25%), linear-gradient(-45deg, #1b222e 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1b222e 75%), linear-gradient(-45deg, transparent 75%, #1b222e 75%);
    background-size: 12px 12px; background-position: 0 0, 0 6px, 6px -6px, -6px 0; background-color: #11161f;
  }
  .thumb-box img { max-width: 38px; max-height: 38px; image-rendering: pixelated; }
  .thumb-icon { font-size: 16px; color: var(--accent); }
  .name-cell .fname { font-weight: 600; color: var(--text); word-break: break-word; }
  .name-cell .fpath { font-size: 11px; color: var(--muted); margin-top: 2px; display: flex; gap: 6px; flex-wrap: wrap; }
  .badge { display: inline-block; font-size: 10px; padding: 1px 6px; border-radius: 4px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; }
  .b-unreviewed { background: #202837; color: #9aa7bc; }
  .b-approved { background: rgba(62,207,142,0.16); color: var(--green); border: 1px solid rgba(62,207,142,0.35); }
  .b-edit { background: rgba(245,165,36,0.16); color: var(--amber); border: 1px solid rgba(245,165,36,0.38); }
  .b-redo { background: rgba(241,91,108,0.18); color: var(--red); border: 1px solid rgba(241,91,108,0.42); }
  .b-re-review { background: rgba(167,139,250,0.18); color: var(--purple); border: 1px solid rgba(167,139,250,0.45); }
  .b-deferred { background: #1c222d; color: #7a8699; border: 1px solid #2b3444; }
  .b-warn { background: rgba(245,165,36,0.13); color: #f6c065; border: 1px solid rgba(245,165,36,0.3); }
  .b-new { background: rgba(88,213,201,0.16); color: var(--accent); }
  .b-mod { background: #1d2533; color: #9db2cc; }
  .note-preview { font-size: 11px; color: var(--muted); max-width: 240px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .sec-card { background: var(--panel2); border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
  .sec-title { font-size: 11px; text-transform: uppercase; letter-spacing: 0.6px; color: var(--muted); margin: 0 0 8px 0; display: flex; justify-content: space-between; align-items: center; }

  .stage-wrap {
    border-radius: 8px; border: 1px solid var(--border); min-height: 220px;
    display: flex; align-items: center; justify-content: center; overflow: auto; position: relative; padding: 14px;
  }
  .bg-checker {
    background-image: linear-gradient(45deg, #242d3c 25%, transparent 25%), linear-gradient(-45deg, #242d3c 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #242d3c 75%), linear-gradient(-45deg, transparent 75%, #242d3c 75%);
    background-size: 16px 16px; background-position: 0 0, 0 8px, 8px -8px, -8px 0; background-color: #161c26;
  }
  .bg-dark { background: #0d1118; }
  .bg-mid { background: #4b5563; }
  .bg-light { background: #d6dde8; }
  .preview-img { image-rendering: pixelated; display: block; }
  .tile-grid { width: 256px; height: 256px; image-rendering: pixelated; background-repeat: repeat; border: 1px solid #394861; }
  .ctrl-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 8px; }
  .ctrl-row button.on { border-color: var(--accent); background: #16373a; color: #d8fffb; }

  .ledger-mock { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
  .mock-btn {
    display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: 4px;
    font-size: 12px; color: #eae0c2; border: 1px solid #474c5c;
  }
  .mock-btn.m-norm { background: rgba(15, 20, 28, 0.92); }
  .mock-btn.m-hover { background: rgba(33, 43, 56, 0.96); border-color: #eab354; }
  .mock-btn.m-sel { background: rgba(26, 36, 46, 0.94); border-color: #75ebe0; border-width: 2px; }
  .mock-btn img { width: 28px; height: 28px; image-rendering: pixelated; }

  .side-by-side { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 10px; }
  .raw-box { background: #0e131b; border: 1px solid var(--border); border-radius: 6px; padding: 8px; text-align: center; }
  .raw-box img { max-width: 100%; max-height: 180px; border-radius: 4px; }
  .raw-box .cap { font-size: 11px; color: var(--muted); margin-top: 4px; }

  .wave-canvas { width: 100%; height: 96px; display: block; background: #0d121a; border-radius: 6px; border: 1px solid var(--border); cursor: pointer; }
  .audio-bar { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 8px; }
  .time-readout { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 11px; color: var(--muted); margin-left: auto; }

  .verdict-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
  .v-btn { padding: 8px 6px; font-weight: 600; font-size: 12px; text-align: center; }
  .v-btn.v-approved.active { background: rgba(62,207,142,0.22); border-color: var(--green); color: var(--green); }
  .v-btn.v-edit.active { background: rgba(245,165,36,0.22); border-color: var(--amber); color: var(--amber); }
  .v-btn.v-redo.active { background: rgba(241,91,108,0.24); border-color: var(--red); color: var(--red); }
  .v-btn.v-deferred.active { background: #263042; border-color: #7a8699; color: #cbd5e1; }

  .tag-chips { display: flex; flex-wrap: wrap; gap: 5px; }
  .chip { font-size: 11px; padding: 3px 8px; border-radius: 999px; background: #121824; border: 1px solid var(--border); color: var(--muted); cursor: pointer; }
  .chip.on { background: rgba(245,165,36,0.18); border-color: var(--amber); color: #ffd180; }
  textarea { width: 100%; min-height: 70px; padding: 8px; resize: vertical; background: #0e131b; }
  .meta-grid { display: flex; flex-wrap: wrap; gap: 6px; font-size: 11px; color: var(--muted); }
  .meta-kv { background: #10151f; border: 1px solid var(--border); border-radius: 5px; padding: 3px 7px; }
  .meta-kv b { color: var(--text); }
  .prev-notes { background: rgba(167,139,250,0.1); border: 1px solid rgba(167,139,250,0.35); border-radius: 6px; padding: 8px; font-size: 12px; }
  .model-tex-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  .model-tex-strip img { width: 64px; height: 64px; image-rendering: pixelated; border: 1px solid var(--border); border-radius: 4px; background: #0d1118; }
  .toast {
    position: fixed; bottom: 16px; right: 16px; background: #173b3e; color: #d8fffb;
    border: 1px solid var(--accent); padding: 8px 14px; border-radius: 8px; font-size: 12px;
    opacity: 0; pointer-events: none; transition: opacity 0.2s; z-index: 99;
  }
  .toast.show { opacity: 1; }
  .shortcuts { font-size: 11px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 8px; }
  kbd { background: #0c1017; border: 1px solid #313d52; border-radius: 4px; padding: 1px 5px; font-size: 10px; color: #cbd5e1; }
  .preview-img, .tile-grid { cursor: zoom-in; }
  .tool-fb-drawer {
    display: none; padding: 10px 16px; background: #101622; border-bottom: 1px solid var(--border);
    gap: 10px; align-items: flex-start; flex-shrink: 0;
  }
  .tool-fb-drawer.open { display: flex; }
  .tool-fb-drawer textarea { flex: 1; min-height: 54px; }
  .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--gold); margin-left: 5px; vertical-align: middle; }
  .lightbox {
    display: none; position: fixed; inset: 0; z-index: 200; background: rgba(7, 10, 15, 0.96);
    flex-direction: column;
  }
  .lightbox.open { display: flex; }
  .lb-bar {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 16px;
    background: #111622; border-bottom: 1px solid var(--border);
  }
  .lb-title { font-weight: 700; font-size: 14px; margin-right: 8px; }
  .lb-stage {
    flex: 1; display: flex; align-items: center; justify-content: center; gap: 24px;
    overflow: auto; padding: 24px;
  }
  .lb-card {
    display: flex; flex-direction: column; align-items: center; gap: 8px;
    padding: 16px; border-radius: 10px; border: 1px solid var(--border);
  }
  .lb-card img { image-rendering: pixelated; display: block; }
  .lb-cap { font-size: 12px; color: var(--muted); }
</style>
</head>
<body>
<header>
  <div class="brand">
    <h1>Asset Review Gate</h1>
    <span class="pill" id="projectName">loading...</span>
  </div>
  <div class="stats" id="statsBar"></div>
  <div class="hdr-actions">
    <button id="toolFbBtn" onclick="toggleToolFb()" title="Add feedback about the review tool itself to include in the prompt">Tool Feedback</button>
    <button onclick="rescanDisk()" title="Re-scan assets on disk and detect updated hashes">Rescan Disk</button>
    <button class="primary" onclick="copyReviewPrompt()" title="Copy all Redo/Edit items + Tool Feedback as a Markdown prompt for chat">Copy Review Prompt</button>
  </div>
</header>

<div class="tool-fb-drawer" id="toolFbDrawer">
  <div style="min-width:160px;">
    <div style="font-weight:700; font-size:12px;">Feedback for Review Tool</div>
    <div style="font-size:11px; color:var(--muted); margin-top:2px;">Auto-saved &amp; included in Copy Review Prompt</div>
  </div>
  <textarea id="toolFbInput" placeholder="Notes on UI, controls, shortcuts, or workflow improvements for asset_review.py..." oninput="scheduleToolFbSave()" onblur="saveToolFb()"></textarea>
  <button onclick="toggleToolFb()">Done</button>
</div>

<div class="toolbar">
  <div class="tabs" id="scopeTabs"></div>
  <div class="spacer"></div>
  <select id="folderFilter" onchange="renderTable()"></select>
  <input type="search" id="searchBox" placeholder="Search assets... (/)" oninput="renderTable()" />
</div>

<div class="workspace">
  <div class="table-pane">
    <table>
      <thead>
        <tr>
          <th class="thumb-cell">Prev</th>
          <th>Asset</th>
          <th>Info</th>
          <th>Status</th>
          <th>Notes</th>
        </tr>
      </thead>
      <tbody id="assetRows"></tbody>
    </table>
  </div>
  <div class="inspector-pane" id="inspector">
    <div style="color:var(--muted); padding:20px;">Select an asset row to inspect.</div>
  </div>
</div>

<div class="lightbox" id="lightbox" onclick="if(event.target===this) closeLightbox()">
  <div class="lb-bar" id="lbBar"></div>
  <div class="lb-stage" id="lbStage" onclick="if(event.target===this) closeLightbox()"></div>
</div>

<div class="toast" id="toast"></div>

<script>
const VISUAL_TAGS = ["bad-alpha","grey-box-bg","unreadable-at-scale","style-mismatch","tile-seam","baked-light","bad-text","wrong-silhouette"];
const AUDIO_TAGS = ["musical-bleed","slow-onset","clipped-tail","too-long","too-loud","metallic-scrape","loop-seam","off-prompt"];
const MODEL_TAGS = ["bad-uv","wrong-scale","blocky-silhouette","texel-mismatch","missing-bbmodel"];
const VISUAL_TIERS = ["", "Local-Library", "Open-Source", "Paid-Pack", "AI-Fast", "AI-Hero", "Re-Finish", "Re-Pack"];
const MODEL_TIERS = ["", "Local-Library", "Open-Source", "Paid-Pack", "Mesh-Cleanup", "AI-3D"];
const AUDIO_TIERS = ["", "Local-Library", "Open-Source", "Paid-Pack", "Audio-DSP", "AI-SFX", "AI-Music-Voice"];

const TABS = [
  { id: "all", label: "All" },
  { id: "changed", label: "New / Changed" },
  { id: "needs", label: "Needs Review" },
  { id: "queue", label: "Redo / Edit Queue" },
  { id: "visual", label: "Visual (2D)" },
  { id: "audio", label: "Audio" },
  { id: "models", label: "3D Models" },
  { id: "staging", label: "Staging" },
];

let allAssets = [];
let filteredAssets = [];
let activeTab = "all";
let selectedKey = null;

// Visual inspector toggles
let imgZoom = 4; // 0 = fit, else 1/2/4/8
let imgBg = "bg-checker";
let tileMode = false;
let lightboxOpen = false;
let lbZoom = 0; // 0 = Fit large, or 2/4/8/12
let lbShowRaw = false;
let toolFeedbackText = "";

// Audio state
let audioEl = new Audio();
let audioLoop = false;
let audioPitch = 1.0;
let audioWaveData = null;
let audioPlayingKey = null;
let audioRaf = null;
let activeCandidateIdx = 0;
let playRawAudio = false;

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove("show"), 2000);
}

function fileUrl(slot, rel, cacheBust) {
  return `/api/file?slot=${encodeURIComponent(slot)}&rel=${encodeURIComponent(rel)}&v=${encodeURIComponent(cacheBust || "")}`;
}

async function fetchAssets(keepSelection = true) {
  const res = await fetch("/api/assets");
  const data = await res.json();
  allAssets = data.assets || [];
  toolFeedbackText = data.tool_feedback || "";
  const fbInput = document.getElementById("toolFbInput");
  if (fbInput && document.activeElement !== fbInput) fbInput.value = toolFeedbackText;
  updateToolFbButton();
  document.getElementById("projectName").textContent = data.project_name || "project";
  if (!keepSelection && data.default_scope && TABS.some(t => t.id === data.default_scope)) {
    activeTab = data.default_scope;
  }
  renderStats(data.counts || {});
  renderTabs();
  populateFolders();
  renderTable();
  if (selectedKey && allAssets.some(a => a.key === selectedKey)) {
    renderInspector();
  } else if (filteredAssets.length > 0) {
    selectAsset(filteredAssets[0].key);
  }
}

function renderStats(counts) {
  const bar = document.getElementById("statsBar");
  bar.innerHTML = `
    <span class="stat">Total<b>${allAssets.length}</b></span>
    <span class="stat s-approved">Approved<b>${counts.approved || 0}</b></span>
    <span class="stat s-edit">Edit<b>${counts.edit || 0}</b></span>
    <span class="stat s-redo">Redo<b>${counts.redo || 0}</b></span>
    <span class="stat s-rereview">Re-Review<b>${counts["re-review"] || 0}</b></span>
    <span class="stat">Unreviewed<b>${counts.unreviewed || 0}</b></span>
  `;
}

function renderTabs() {
  const wrap = document.getElementById("scopeTabs");
  wrap.innerHTML = TABS.map(t => {
    const cnt = allAssets.filter(a => matchesTab(a, t.id)).length;
    if (t.id === "staging" && cnt === 0) return "";
    return `<button class="tab ${activeTab === t.id ? "active" : ""}" onclick="setTab('${t.id}')">${t.label} (${cnt})</button>`;
  }).join("");
}

function setTab(id) {
  activeTab = id;
  renderTabs();
  renderTable();
}

function populateFolders() {
  const sel = document.getElementById("folderFilter");
  const prev = sel.value;
  const folders = [...new Set(allAssets.map(a => a.folder))].sort();
  sel.innerHTML = `<option value="">All folders (${folders.length})</option>` +
    folders.map(f => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join("");
  if (folders.includes(prev)) sel.value = prev;
}

function matchesTab(a, tabId) {
  if (tabId === "all") return true;
  if (tabId === "changed") return !!a.is_new_or_changed || ["redo","edit","re-review"].includes(a.status);
  if (tabId === "needs") return a.status === "unreviewed" || a.status === "re-review";
  if (tabId === "queue") return a.status === "redo" || a.status === "edit";
  return a.modality === tabId;
}

function renderTable() {
  const q = document.getElementById("searchBox").value.trim().toLowerCase();
  const folder = document.getElementById("folderFilter").value;
  filteredAssets = allAssets.filter(a => {
    if (!matchesTab(a, activeTab)) return false;
    if (folder && a.folder !== folder) return false;
    if (q) {
      const hay = `${a.key} ${a.folder} ${(a.tags||[]).join(" ")} ${a.note||""} ${a.target_tier||""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const tbody = document.getElementById("assetRows");
  tbody.innerHTML = filteredAssets.map(a => {
    const sel = a.key === selectedKey ? "selected" : "";
    let thumb = `<span class="thumb-icon">?</span>`;
    if (a.modality === "visual" || (a.modality === "staging" && a.sub_modality === "visual")) {
      thumb = `<img src="${fileUrl(a.slot, a.rel, a.sha256)}" loading="lazy" />`;
    } else if (a.modality === "audio" || (a.modality === "staging" && a.sub_modality === "audio")) {
      thumb = `<span class="thumb-icon">&#9835;</span>`;
    } else if (a.modality === "models") {
      thumb = `<span class="thumb-icon">&#9651;</span>`;
    }
    let info = "";
    if (a.modality === "visual") {
      info = `${a.meta.width || "?"}&times;${a.meta.height || "?"} ${a.meta.mode || ""}`;
    } else if (a.modality === "audio") {
      const d = a.meta.duration_sec != null ? `${a.meta.duration_sec.toFixed(2)}s` : "?s";
      info = `${d}${a.meta.peak_db != null ? ` · ${a.meta.peak_db}dB` : ""}`;
    } else if (a.modality === "models") {
      info = `${a.meta.triangles || 0} tris`;
    } else if (a.modality === "staging") {
      info = `${(a.candidates || []).length} seeds`;
    }
    const warns = (a.warnings || []).map(w => `<span class="badge b-warn">${w}</span>`).join(" ");
    const newBadge = a.is_new_or_changed ? `<span class="badge b-new">changed</span>` : "";
    const tierBadge = a.target_tier ? `<span class="badge b-mod">${escapeHtml(a.target_tier)}</span>` : "";
    return `<tr class="${sel}" data-key="${escapeHtml(a.key)}" onclick="selectAsset(${JSON.stringify(a.key)})">
      <td class="thumb-cell"><div class="thumb-box">${thumb}</div></td>
      <td class="name-cell">
        <div class="fname">${escapeHtml(a.name)}</div>
        <div class="fpath"><span>${escapeHtml(a.folder)}</span> ${newBadge} ${warns}</div>
      </td>
      <td style="white-space:nowrap; color:var(--muted); font-size:11px;">${info}</td>
      <td style="white-space:nowrap;"><span class="badge b-${a.status}">${a.status}</span> ${tierBadge}</td>
      <td><div class="note-preview">${escapeHtml(a.note || (a.tags || []).join(", "))}</div></td>
    </tr>`;
  }).join("");
}

function selectAsset(key) {
  if (selectedKey !== key) {
    stopAudio();
    activeCandidateIdx = 0;
    playRawAudio = false;
  }
  selectedKey = key;
  document.querySelectorAll("#assetRows tr").forEach(tr => {
    tr.classList.toggle("selected", tr.dataset.key === key);
  });
  const row = document.querySelector(`#assetRows tr[data-key="${CSS.escape(key)}"]`);
  if (row) row.scrollIntoView({ block: "nearest" });
  renderInspector();
}

function getSelected() {
  return allAssets.find(a => a.key === selectedKey) || null;
}

function renderInspector() {
  const pane = document.getElementById("inspector");
  const a = getSelected();
  if (!a) {
    pane.innerHTML = `<div style="color:var(--muted); padding:20px;">Select an asset row to inspect.</div>`;
    return;
  }

  const prevHtml = (a.previous_notes && a.previous_notes.length > 0 && a.status === "re-review")
    ? `<div class="prev-notes"><b>Previous Review Note (Hash Changed &rarr; Re-Review):</b><br/>` +
      a.previous_notes.slice(-2).map(p => `[${p.status}${p.target_tier ? " / " + p.target_tier : ""}] ${escapeHtml(p.note || (p.tags||[]).join(", "))}`).join("<br/>") +
      `</div>`
    : "";

  let mediaHtml = "";
  const isVisual = a.modality === "visual" || (a.modality === "staging" && a.sub_modality === "visual");
  const isAudio = a.modality === "audio" || (a.modality === "staging" && a.sub_modality === "audio");

  if (isVisual) {
    const activeRel = a.modality === "staging" ? (a.candidates[activeCandidateIdx]?.rel || a.rel) : a.rel;
    const activeRaw = a.modality === "staging" ? (a.candidates[activeCandidateIdx]?.raw_rel || a.raw_rel) : a.raw_rel;
    const url = fileUrl(a.slot, activeRel, a.sha256);
    const w = a.meta.width || 64;
    const h = a.meta.height || 64;
    const imgStyle = imgZoom === 0
      ? `max-width:100%; max-height:280px;`
      : `width:${w * imgZoom}px; height:${h * imgZoom}px;`;
    const stageContent = tileMode
      ? `<div class="tile-grid" onclick="openLightbox()" title="Click or press F for Fullscreen" style="background-image:url('${url}'); background-size:${Math.max(64, w*2)}px ${Math.max(64, h*2)}px;"></div>`
      : `<img class="preview-img" src="${url}" onclick="openLightbox()" title="Click or press F for Fullscreen" style="${imgStyle}" />`;

    const isIcon = a.folder.includes("ui/items") || a.folder.includes("ui/skills");
    const ledgerMock = isIcon ? `
      <div style="margin-top:8px;">
        <div class="sec-title"><span>UI Button Context Preview (Traveler's Ledger)</span><span>28px scale</span></div>
        <div class="ledger-mock">
          <div class="mock-btn m-norm"><img src="${url}" /><span>Normal</span></div>
          <div class="mock-btn m-hover"><img src="${url}" /><span>Hover</span></div>
          <div class="mock-btn m-sel"><img src="${url}" /><span>Selected</span></div>
        </div>
      </div>` : "";

    const rawPanel = activeRaw ? `
      <div class="side-by-side">
        <div class="raw-box"><img src="${url}" style="image-rendering:pixelated; width:128px; height:auto;" /><div class="cap">Finished (${w}&times;${h}, ${a.meta.mode || ""})</div></div>
        <div class="raw-box"><img src="${fileUrl(a.modality === 'staging' ? 'staging' : 'raw', activeRaw, a.sha256)}" /><div class="cap">Archived High-Res Raw</div></div>
      </div>` : "";

    const candBar = a.modality === "staging" ? renderCandidateBar(a) : "";

    mediaHtml = `
      <div class="sec-card">
        <div class="sec-title"><span>Visual Preview</span><span>${w}&times;${h} · ${a.meta.mode || "?"} · ${a.meta.has_alpha ? "Alpha RGBA" : "Opaque"} · ${a.meta.colors || "?"} colors</span></div>
        ${candBar}
        <div class="ctrl-row">
          ${[1,2,4,8,0].map(z => `<button class="${imgZoom===z ? "on" : ""}" onclick="setZoom(${z})">${z===0?"Fit":z+"x"}</button>`).join("")}
          <span style="width:8px;"></span>
          <button class="${imgBg==='bg-checker'?'on':''}" onclick="setBg('bg-checker')">Alpha</button>
          <button class="${imgBg==='bg-dark'?'on':''}" onclick="setBg('bg-dark')">Dark</button>
          <button class="${imgBg==='bg-mid'?'on':''}" onclick="setBg('bg-mid')">Mid</button>
          <button class="${imgBg==='bg-light'?'on':''}" onclick="setBg('bg-light')">Light</button>
          <button class="${tileMode?'on':''}" onclick="toggleTile()" title="Toggle 2x2 Tile Seam Preview (T)">2&times;2 Tile</button>
          <button onclick="openLightbox()" title="Inspect Fullscreen (F)">Fullscreen (F)</button>
        </div>
        <div class="stage-wrap ${imgBg}">${stageContent}</div>
        ${ledgerMock}
        ${rawPanel}
      </div>`;
  } else if (isAudio) {
    const candBar = a.modality === "staging" ? renderCandidateBar(a) : "";
    const hasRaw = !!(a.modality === "staging" ? a.candidates[activeCandidateIdx]?.raw_rel : a.raw_rel);
    mediaHtml = `
      <div class="sec-card">
        <div class="sec-title"><span>Audio Audition &amp; Waveform</span><span id="audioMetaLine">${a.meta.duration_sec != null ? a.meta.duration_sec.toFixed(2)+'s' : '...'}</span></div>
        ${candBar}
        <canvas class="wave-canvas" id="waveCanvas" width="520" height="96"></canvas>
        <div class="audio-bar">
          <button class="primary" id="playBtn" onclick="togglePlay()">&#9654; Play (Space)</button>
          <button class="${audioLoop?'on':''}" id="loopBtn" onclick="toggleLoop()">Loop (L)</button>
          <span style="color:var(--muted); font-size:11px; margin-left:4px;">Pitch:</span>
          ${[0.75, 1.0, 1.25, 1.5].map(r => `<button class="${audioPitch===r?'on':''}" onclick="setPitch(${r})">${r}x</button>`).join("")}
          ${hasRaw ? `<button class="${playRawAudio?'on':''}" onclick="toggleRawAudio()">Raw WAV</button>` : ""}
          <span class="time-readout" id="timeReadout">0.00 / 0.00s</span>
        </div>
      </div>`;
  } else if (a.modality === "models") {
    const compImgs = (a.meta.textures || []).map(t => `<img src="${fileUrl('asset', t, a.sha256)}" title="${escapeHtml(t)}" />`).join("");
    const embImgs = (a.meta.embedded_textures || []).map((u, idx) => `<img src="${u}" title="Embedded #${idx}" />`).join("");
    mediaHtml = `
      <div class="sec-card">
        <div class="sec-title"><span>3D Model Metadata</span><span>${a.meta.triangles || 0} triangles · ${a.meta.nodes || 0} nodes</span></div>
        <div class="meta-grid">
          <span class="meta-kv">Source .bbmodel: <b>${a.meta.has_bbmodel ? "Present" : "Missing"}</b></span>
          <span class="meta-kv">Size: <b>${((a.meta.size_bytes||0)/1024).toFixed(1)} KB</b></span>
        </div>
        <div class="sec-title" style="margin-top:10px;"><span>Textures (${(a.meta.textures||[]).length + (a.meta.embedded_textures||[]).length})</span></div>
        <div class="model-tex-strip">${compImgs}${embImgs || (compImgs ? "" : "<span style='color:var(--muted)'>No textures detected</span>")}</div>
      </div>`;
  }

  const tagPool = isAudio ? AUDIO_TAGS : (a.modality === "models" ? MODEL_TAGS : VISUAL_TAGS);
  const baseTiers = isAudio ? AUDIO_TIERS : (a.modality === "models" ? MODEL_TIERS : VISUAL_TIERS);
  const tierPool = (a.target_tier && !baseTiers.includes(a.target_tier)) ? [...baseTiers, a.target_tier] : baseTiers;
  const activeTags = new Set(a.tags || []);

  pane.innerHTML = `
    <div>
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
        <div>
          <div style="font-size:15px; font-weight:700;">${escapeHtml(a.name)}</div>
          <div style="font-size:11px; color:var(--muted); margin-top:2px;">${escapeHtml(a.key)}</div>
        </div>
        <span class="badge b-${a.status}" style="font-size:11px; padding:3px 8px;">${a.status}</span>
      </div>
      <div class="meta-grid" style="margin-top:8px;">
        <span class="meta-kv">Refs: <b>${a.ref_count}</b>${a.refs && a.refs.length ? " (" + escapeHtml(a.refs[0]) + ")" : ""}</span>
        <span class="meta-kv">Hash: <b>${(a.sha256||"").slice(0,8)}</b></span>
        ${a.is_new_or_changed ? `<span class="badge b-new">Git Changed</span>` : ""}
      </div>
    </div>
    ${prevHtml}
    ${mediaHtml}
    <div class="sec-card">
      <div class="sec-title"><span>Verdict</span><span>Auto-saves to ledger</span></div>
      <div class="verdict-row">
        <button class="v-btn v-approved ${a.status==='approved'?'active':''}" onclick="setVerdict('approved')">Approve (A)</button>
        <button class="v-btn v-edit ${a.status==='edit'?'active':''}" onclick="setVerdict('edit')">Edit (E)</button>
        <button class="v-btn v-redo ${a.status==='redo'?'active':''}" onclick="setVerdict('redo')">Redo (R)</button>
        <button class="v-btn v-deferred ${a.status==='deferred'?'active':''}" onclick="setVerdict('deferred')">Defer (D)</button>
      </div>
      <div style="margin-top:10px;">
        <div class="sec-title"><span>Issue Tags</span></div>
        <div class="tag-chips">
          ${tagPool.map(t => `<span class="chip ${activeTags.has(t)?'on':''}" onclick="toggleTag('${t}')">${t}</span>`).join("")}
        </div>
      </div>
      <div style="margin-top:10px; display:flex; gap:8px; align-items:center;">
        <label style="font-size:11px; color:var(--muted); white-space:nowrap;">Target Tier:</label>
        <select id="tierSelect" style="flex:1; padding:5px 8px;" onchange="saveCurrentFields()">
          ${tierPool.map(t => `<option value="${t}" ${a.target_tier===t?'selected':''}>${t || "(auto)"}</option>`).join("")}
        </select>
      </div>
      <div style="margin-top:10px;">
        <div class="sec-title"><span>Feedback for Agent</span><span>Translated into prompts/DSP</span></div>
        <textarea id="noteInput" placeholder="Describe what feels off or what you want changed (for the agent, not sent verbatim to the model)..." oninput="scheduleNoteSave()" onblur="saveCurrentFields()">${escapeHtml(a.note || "")}</textarea>
      </div>
    </div>
    <div class="shortcuts">
      <span><kbd>J</kbd>/<kbd>K</kbd> Nav</span>
      <span><kbd>A</kbd> Approve</span>
      <span><kbd>E</kbd> Edit</span>
      <span><kbd>R</kbd> Redo</span>
      <span><kbd>Space</kbd> Audio</span>
      <span><kbd>L</kbd> Loop</span>
      <span><kbd>T</kbd> Tile</span>
      <span><kbd>C</kbd> Backdrop</span>
      <span><kbd>F</kbd> Fullscreen</span>
    </div>
  `;

  if (isAudio) {
    loadAudioForSelected(a);
  }
}

function renderCandidateBar(a) {
  const cands = a.candidates || [];
  return `<div class="ctrl-row" style="margin-bottom:10px;">
    <span style="font-size:11px; color:var(--muted);">Seeds:</span>
    ${cands.map((c, i) => `<button class="${activeCandidateIdx===i?'on':''}" onclick="pickCandidatePreview(${i})">${c.label.toUpperCase()}</button>`).join("")}
    <span style="width:6px;"></span>
    ${cands.map(c => `<button class="${a.winner_candidate===c.label?'primary':''}" onclick="setWinner('${c.label}')">Pick Winner: ${c.label.toUpperCase()}</button>`).join("")}
  </div>`;
}

function pickCandidatePreview(idx) {
  stopAudio();
  activeCandidateIdx = idx;
  renderInspector();
}

async function setWinner(label) {
  const a = getSelected();
  if (!a) return;
  a.winner_candidate = label;
  a.status = "approved";
  await persistAsset(a);
  toast(`Selected ${label.toUpperCase()} as winner`);
}

function setZoom(z) { imgZoom = z; renderInspector(); }
function setBg(cls) { imgBg = cls; renderInspector(); if (lightboxOpen) renderLightbox(); }
function toggleTile() { tileMode = !tileMode; renderInspector(); if (lightboxOpen) renderLightbox(); }
function cycleBg() {
  const order = ["bg-checker", "bg-dark", "bg-mid", "bg-light"];
  imgBg = order[(order.indexOf(imgBg) + 1) % order.length];
  renderInspector();
  if (lightboxOpen) renderLightbox();
}

function openLightbox() {
  const a = getSelected();
  if (!a) return;
  const isVisual = a.modality === "visual" || (a.modality === "staging" && a.sub_modality === "visual");
  if (!isVisual) return;
  lightboxOpen = true;
  document.getElementById("lightbox").classList.add("open");
  renderLightbox();
}

function closeLightbox() {
  lightboxOpen = false;
  document.getElementById("lightbox").classList.remove("open");
}

function setLbZoom(z) { lbZoom = z; renderLightbox(); }
function toggleLbRaw() { lbShowRaw = !lbShowRaw; renderLightbox(); }

function renderLightbox() {
  const a = getSelected();
  if (!a || !lightboxOpen) return;
  const activeRel = a.modality === "staging" ? (a.candidates[activeCandidateIdx]?.rel || a.rel) : a.rel;
  const activeRaw = a.modality === "staging" ? (a.candidates[activeCandidateIdx]?.raw_rel || a.raw_rel) : a.raw_rel;
  const url = fileUrl(a.slot, activeRel, a.sha256);
  const w = a.meta.width || 64;
  const h = a.meta.height || 64;

  document.getElementById("lbBar").innerHTML = `
    <span class="lb-title">${escapeHtml(a.name)}</span>
    <span class="badge b-${a.status}">${a.status}</span>
    <span style="color:var(--muted); font-size:11px;">${w}&times;${h} ${a.meta.mode || ""}</span>
    <span style="width:10px;"></span>
    ${[0,2,4,8,12].map(z => `<button class="${lbZoom===z?'on':''}" onclick="setLbZoom(${z})">${z===0?'Fit':z+'x'}</button>`).join("")}
    <span style="width:6px;"></span>
    <button class="${imgBg==='bg-checker'?'on':''}" onclick="setBg('bg-checker')">Alpha</button>
    <button class="${imgBg==='bg-dark'?'on':''}" onclick="setBg('bg-dark')">Dark</button>
    <button class="${imgBg==='bg-mid'?'on':''}" onclick="setBg('bg-mid')">Mid</button>
    <button class="${imgBg==='bg-light'?'on':''}" onclick="setBg('bg-light')">Light</button>
    <button class="${tileMode?'on':''}" onclick="toggleTile()">2&times;2 Tile</button>
    ${activeRaw ? `<button class="${lbShowRaw?'on':''}" onclick="toggleLbRaw()">Side-by-Side Raw</button>` : ""}
    <span style="flex:1;"></span>
    <button class="v-btn v-approved ${a.status==='approved'?'active':''}" onclick="setVerdict('approved')">Approve (A)</button>
    <button class="v-btn v-edit ${a.status==='edit'?'active':''}" onclick="setVerdict('edit')">Edit (E)</button>
    <button class="v-btn v-redo ${a.status==='redo'?'active':''}" onclick="setVerdict('redo')">Redo (R)</button>
    <button onclick="closeLightbox()">Close (Esc)</button>
  `;

  const imgStyle = lbZoom === 0
    ? `min-width:min(55vh, 520px); max-width:85vw; max-height:76vh; width:auto; height:auto; object-fit:contain;`
    : `width:${w * lbZoom}px; height:${h * lbZoom}px;`;
  const mainVisual = tileMode
    ? `<div class="tile-grid" style="width:min(70vh, 640px); height:min(70vh, 640px); background-image:url('${url}'); background-size:${Math.max(96, w*3)}px ${Math.max(96, h*3)}px;"></div>`
    : `<img src="${url}" style="${imgStyle}" />`;

  let rawHtml = "";
  if (lbShowRaw && activeRaw) {
    const rawUrl = fileUrl(a.modality === "staging" ? "staging" : "raw", activeRaw, a.sha256);
    rawHtml = `<div class="lb-card ${imgBg}"><img src="${rawUrl}" style="max-width:40vw; max-height:74vh; image-rendering:auto;" /><div class="lb-cap">Archived High-Res Raw</div></div>`;
  }

  document.getElementById("lbStage").innerHTML = `
    <div class="lb-card ${imgBg}">${mainVisual}<div class="lb-cap">Finished (${w}&times;${h}, ${a.meta.has_alpha ? "Alpha RGBA" : "Opaque"})</div></div>
    ${rawHtml}
  `;
}

function toggleToolFb() {
  const drawer = document.getElementById("toolFbDrawer");
  drawer.classList.toggle("open");
  if (drawer.classList.contains("open")) {
    document.getElementById("toolFbInput").focus();
  }
}

function updateToolFbButton() {
  const btn = document.getElementById("toolFbBtn");
  if (!btn) return;
  const has = !!(toolFeedbackText && toolFeedbackText.trim());
  btn.innerHTML = has ? `Tool Feedback<span class="dot"></span>` : `Tool Feedback`;
}

let toolFbTimer = null;
function scheduleToolFbSave() {
  toolFeedbackText = document.getElementById("toolFbInput").value;
  updateToolFbButton();
  clearTimeout(toolFbTimer);
  toolFbTimer = setTimeout(saveToolFb, 350);
}

async function saveToolFb() {
  const el = document.getElementById("toolFbInput");
  if (!el) return;
  toolFeedbackText = el.value;
  updateToolFbButton();
  await fetch("/api/tool-feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool_feedback: toolFeedbackText }),
  });
}

function currentAudioTarget(a) {
  if (a.modality === "staging") {
    const c = a.candidates[activeCandidateIdx] || a.candidates[0];
    if (playRawAudio && c.raw_rel) return { slot: "staging", rel: c.raw_rel };
    return { slot: "staging", rel: c.rel };
  }
  if (playRawAudio && a.raw_rel) return { slot: "raw", rel: a.raw_rel };
  return { slot: a.slot, rel: a.rel };
}

async function loadAudioForSelected(a) {
  const target = currentAudioTarget(a);
  audioWaveData = null;
  const res = await fetch(`/api/waveform?slot=${encodeURIComponent(target.slot)}&rel=${encodeURIComponent(target.rel)}`);
  if (res.ok) {
    audioWaveData = await res.json();
    const metaEl = document.getElementById("audioMetaLine");
    if (metaEl) {
      const dur = audioWaveData.duration_sec != null ? audioWaveData.duration_sec.toFixed(2) + "s" : "?";
      const sr = audioWaveData.sample_rate ? `${(audioWaveData.sample_rate/1000).toFixed(1)}kHz` : "";
      const pk = audioWaveData.peak_db != null ? `peak ${audioWaveData.peak_db} dB` : "";
      metaEl.textContent = [dur, sr, pk].filter(Boolean).join(" · ");
    }
    drawWaveform(0);
  }
  const canvas = document.getElementById("waveCanvas");
  if (canvas) {
    canvas.onclick = (ev) => {
      const rect = canvas.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      ensureAudioLoaded(a);
      if (audioEl.duration) audioEl.currentTime = frac * audioEl.duration;
      if (audioEl.paused) togglePlay();
    };
  }
}

function ensureAudioLoaded(a) {
  const target = currentAudioTarget(a);
  const srcKey = `${target.slot}:${target.rel}:${a.sha256}`;
  if (audioPlayingKey !== srcKey) {
    audioEl.src = fileUrl(target.slot, target.rel, a.sha256);
    audioPlayingKey = srcKey;
  }
  audioEl.loop = audioLoop;
  audioEl.preservesPitch = false;
  audioEl.webkitPreservesPitch = false;
  audioEl.playbackRate = audioPitch;
}

function togglePlay() {
  const a = getSelected();
  if (!a) return;
  if (!(a.modality === "audio" || (a.modality === "staging" && a.sub_modality === "audio"))) return;
  ensureAudioLoaded(a);
  if (audioEl.paused) {
    audioEl.play().catch(() => {});
    startWaveLoop();
  } else {
    audioEl.pause();
    updatePlayBtn();
  }
}

function stopAudio() {
  audioEl.pause();
  audioEl.currentTime = 0;
  audioPlayingKey = null;
  if (audioRaf) cancelAnimationFrame(audioRaf);
  audioRaf = null;
}

function toggleLoop() {
  audioLoop = !audioLoop;
  audioEl.loop = audioLoop;
  const b = document.getElementById("loopBtn");
  if (b) b.classList.toggle("on", audioLoop);
}

function setPitch(rate) {
  audioPitch = rate;
  audioEl.preservesPitch = false;
  audioEl.webkitPreservesPitch = false;
  audioEl.playbackRate = rate;
  renderInspector();
}

function toggleRawAudio() {
  stopAudio();
  playRawAudio = !playRawAudio;
  renderInspector();
}

function updatePlayBtn() {
  const btn = document.getElementById("playBtn");
  if (btn) btn.innerHTML = audioEl.paused ? "&#9654; Play (Space)" : "&#9646;&#9646; Pause (Space)";
}

function startWaveLoop() {
  updatePlayBtn();
  const tick = () => {
    const dur = audioEl.duration || (audioWaveData && audioWaveData.duration_sec) || 0;
    const cur = audioEl.currentTime || 0;
    drawWaveform(dur > 0 ? cur / dur : 0);
    const rd = document.getElementById("timeReadout");
    if (rd) rd.textContent = `${cur.toFixed(2)} / ${dur.toFixed(2)}s`;
    if (!audioEl.paused) {
      audioRaf = requestAnimationFrame(tick);
    } else {
      updatePlayBtn();
    }
  };
  if (audioRaf) cancelAnimationFrame(audioRaf);
  audioRaf = requestAnimationFrame(tick);
}

audioEl.addEventListener("ended", () => { updatePlayBtn(); drawWaveform(0); });

function drawWaveform(progress) {
  const canvas = document.getElementById("waveCanvas");
  if (!canvas || !audioWaveData) return;
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#0d121a";
  ctx.fillRect(0, 0, W, H);
  const bins = audioWaveData.bins || [];
  const bw = W / Math.max(1, bins.length);
  const mid = H / 2;
  ctx.strokeStyle = "#1d2738";
  ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(W, mid); ctx.stroke();
  for (let i = 0; i < bins.length; i++) {
    const frac = i / bins.length;
    const h = Math.max(2, bins[i] * (H - 12));
    ctx.fillStyle = frac <= progress ? "#58d5c9" : "#3a506b";
    ctx.fillRect(i * bw + 0.5, mid - h / 2, Math.max(1, bw - 1.5), h);
  }
  if (progress > 0 && progress <= 1) {
    const x = progress * W;
    ctx.strokeStyle = "#eab354";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    ctx.lineWidth = 1;
  }
}

async function setVerdict(status) {
  const a = getSelected();
  if (!a) return;
  a.status = status;
  await persistAsset(a);
}

async function toggleTag(tag) {
  const a = getSelected();
  if (!a) return;
  const set = new Set(a.tags || []);
  if (set.has(tag)) set.delete(tag); else set.add(tag);
  a.tags = [...set].sort();
  await persistAsset(a);
}

let noteTimer = null;
function scheduleNoteSave() {
  clearTimeout(noteTimer);
  noteTimer = setTimeout(saveCurrentFields, 350);
}

async function saveCurrentFields() {
  const a = getSelected();
  if (!a) return;
  const noteEl = document.getElementById("noteInput");
  const tierEl = document.getElementById("tierSelect");
  if (noteEl) a.note = noteEl.value;
  if (tierEl) a.target_tier = tierEl.value;
  await persistAsset(a, false);
}

async function persistAsset(a, rerender = true) {
  const res = await fetch("/api/verdict", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      key: a.key,
      status: a.status,
      tags: a.tags || [],
      note: a.note || "",
      target_tier: a.target_tier || "",
      winner_candidate: a.winner_candidate || "",
    }),
  });
  if (!res.ok) { toast("Save failed"); return; }
  const counts = {};
  for (const it of allAssets) counts[it.status] = (counts[it.status] || 0) + 1;
  renderStats(counts);
  renderTabs();
  renderTable();
  if (rerender) renderInspector();
  if (lightboxOpen) renderLightbox();
}

async function rescanDisk() {
  await fetch("/api/rescan", { method: "POST" });
  await fetchAssets(true);
  toast("Rescanned assets from disk");
}

function copyReviewPrompt() {
  const queue = allAssets.filter(a => a.status === "redo" || a.status === "edit");
  const fb = (toolFeedbackText || "").trim();
  if (queue.length === 0 && !fb) {
    toast("No Redo/Edit items or Tool Feedback to copy");
    return;
  }
  const lines = ["Please process my Asset Review Gate queue:", ""];
  if (fb) {
    lines.push("### Review Tool Feedback", fb, "");
  }
  if (queue.length > 0) {
    lines.push(
      "| Asset | Modality | Verdict | Tier | Tags | Note |",
      "|---|---|---|---|---|---|",
      ...queue.map(a => {
        const tags = (a.tags || []).join(", ") || "—";
        const note = (a.note || "—").replace(/\|/g, "\\|").replace(/\n/g, " ");
        return `| \`${a.key}\` | ${a.modality} | **${a.status}** | ${a.target_tier || "—"} | ${tags} | ${note} |`;
      })
    );
  }
  navigator.clipboard.writeText(lines.join("\n")).then(
    () => toast(`Copied ${queue.length} queued items${fb ? " + tool feedback" : ""} to clipboard`),
    () => toast("Clipboard copy failed")
  );
}

function escapeHtml(s) {
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

document.addEventListener("keydown", (ev) => {
  const tag = (ev.target && ev.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    if (ev.key === "Escape") ev.target.blur();
    return;
  }
  if (ev.key === "Escape" && lightboxOpen) {
    closeLightbox();
    return;
  }
  if (ev.key === "/") {
    ev.preventDefault();
    document.getElementById("searchBox").focus();
    return;
  }
  const idx = filteredAssets.findIndex(a => a.key === selectedKey);
  if (ev.key === "j" || ev.key === "ArrowDown" || (lightboxOpen && ev.key === "ArrowRight")) {
    ev.preventDefault();
    if (filteredAssets.length) {
      selectAsset(filteredAssets[Math.min(filteredAssets.length - 1, idx + 1)].key);
      if (lightboxOpen) renderLightbox();
    }
  } else if (ev.key === "k" || ev.key === "ArrowUp" || (lightboxOpen && ev.key === "ArrowLeft")) {
    ev.preventDefault();
    if (filteredAssets.length) {
      selectAsset(filteredAssets[Math.max(0, idx - 1)].key);
      if (lightboxOpen) renderLightbox();
    }
  } else if (ev.key === "f") {
    if (lightboxOpen) closeLightbox(); else openLightbox();
  } else if (ev.key === "a") {
    setVerdict("approved");
  } else if (ev.key === "e") {
    setVerdict("edit");
  } else if (ev.key === "r") {
    setVerdict("redo");
  } else if (ev.key === "d") {
    setVerdict("deferred");
  } else if (ev.key === " ") {
    ev.preventDefault();
    togglePlay();
  } else if (ev.key === "l") {
    toggleLoop();
  } else if (ev.key === "t") {
    toggleTile();
  } else if (ev.key === "c") {
    cycleBg();
  }
});

fetchAssets(false);
</script>
</body>
</html>
"""


def _add_common_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--project-root", type=Path, default=Path.cwd(), help="Repository root directory.")
    p.add_argument("--assets-dir", type=Path, default=None, help="Assets directory (default: <project-root>/assets).")
    p.add_argument("--raw-dir", type=Path, default=None, help="Optional high-res raw archive directory.")
    p.add_argument("--staging", type=Path, default=None, help="Optional staging directory for multi-seed candidates.")
    p.add_argument("--ledger", type=Path, default=None, help="Path to persistent review JSON ledger.")


def _resolve_paths(args: argparse.Namespace) -> tuple[Path, Path, Path, Path | None, Path | None]:
    project_root = args.project_root.resolve()
    assets_dir = (args.assets_dir if args.assets_dir else project_root / "assets").resolve()
    ledger_path = (args.ledger if args.ledger else default_ledger_path(project_root)).resolve()
    raw_dir = args.raw_dir.resolve() if args.raw_dir else None
    staging_dir = args.staging.resolve() if args.staging else None
    return project_root, assets_dir, ledger_path, raw_dir, staging_dir


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Unified Visual, 3D & Audio Asset Review Board with persistent JSON ledger."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_scan = sub.add_parser("scan", help="Scan assets, update SHA-256 hashes, and refresh the ledger.")
    _add_common_args(p_scan)
    p_scan.add_argument("--scope", choices=("all", "changed", "visual", "audio", "models", "staging"), default="all")

    p_serve = sub.add_parser("serve", help="Start the local interactive Visual + Audio Review Board HTTP server.")
    _add_common_args(p_serve)
    p_serve.add_argument("--scope", choices=("all", "changed", "visual", "audio", "models", "staging"), default="all")
    p_serve.add_argument("--host", default="127.0.0.1")
    p_serve.add_argument("--port", type=int, default=8765)
    p_serve.add_argument("--open", action="store_true", help="Open the board in your default browser.")

    p_sum = sub.add_parser("summary", help="Print assets matching given status(es) for agent execution.")
    _add_common_args(p_sum)
    p_sum.add_argument("--status", default="redo,edit", help="Comma-separated statuses (default: redo,edit).")
    p_sum.add_argument("--format", choices=("table", "json", "markdown"), default="table")

    p_set = sub.add_parser("set", help="Programmatically set verdict/tags/note/tier for a single asset key.")
    _add_common_args(p_set)
    p_set.add_argument("--key", required=True, help="Repo-relative asset key (e.g. assets/ui/items/icon_shortsword.png).")
    p_set.add_argument("--status", choices=VALID_STATUSES, default=None)
    p_set.add_argument("--tag", action="append", default=None)
    p_set.add_argument("--note", default=None)
    p_set.add_argument("--tier", default=None)
    p_set.add_argument("--winner", default=None)

    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    project_root, assets_dir, ledger_path, raw_dir, staging_dir = _resolve_paths(args)

    if args.command == "scan":
        _, items = scan_assets(
            project_root=project_root,
            assets_dir=assets_dir,
            ledger_path=ledger_path,
            raw_dir=raw_dir,
            staging_dir=staging_dir,
            scope=args.scope,
            persist=True,
        )
        counts: dict[str, int] = {}
        for it in items:
            counts[it["status"]] = counts.get(it["status"], 0) + 1
        print(f"[asset-review] Scanned {len(items)} asset(s) -> {ledger_path}")
        print(f"[asset-review] Status counts: {json.dumps(counts)}")
        return 0

    if args.command == "summary":
        ledger, items = scan_assets(
            project_root=project_root,
            assets_dir=assets_dir,
            ledger_path=ledger_path,
            raw_dir=raw_dir,
            staging_dir=staging_dir,
            scope="all",
            persist=False,
        )
        statuses = {s.strip() for s in args.status.split(",") if s.strip()}
        print(format_summary(items, statuses=statuses, fmt=args.format, tool_feedback=str(ledger.get("tool_feedback") or "")))
        return 0

    if args.command == "set":
        ledger = load_ledger(ledger_path)
        rec = apply_verdict(
            ledger,
            args.key,
            status=args.status,
            tags=args.tag,
            note=args.note,
            target_tier=args.tier,
            winner_candidate=args.winner,
        )
        save_ledger(ledger_path, ledger)
        print(f"[asset-review] Updated {args.key} -> {rec['status']} ({ledger_path})")
        return 0

    if args.command == "serve":
        state = ReviewAppState(
            project_root=project_root,
            assets_dir=assets_dir,
            ledger_path=ledger_path,
            raw_dir=raw_dir,
            staging_dir=staging_dir,
            default_scope=args.scope,
        )
        server = create_server(state, host=args.host, port=args.port)
        actual_port = server.server_address[1]
        url = f"http://{args.host}:{actual_port}"
        print(f"[asset-review] Serving {len(state.items)} asset(s) at {url}", flush=True)
        print(f"[asset-review] Ledger: {ledger_path}", flush=True)
        if args.open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\n[asset-review] Shutting down.")
        finally:
            server.server_close()
        return 0

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
