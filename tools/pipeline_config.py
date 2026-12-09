#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Shared cross-project configuration, Drive folder taxonomy, LoRA presets, and catalog helpers."""

from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Verified root folder: My Drive/Assets
DRIVE_ASSETS_ROOT_ID: str = os.environ.get(
    "DUNGEON_DRIVE_ASSETS_ID",
    "12HqHaoXvQlEo9xsbdTfsG1__4Xc6VkS9",
)
DRIVE_MOUNT_ROOT: str = "/content/drive/MyDrive/Assets"
COLAB_HF_CACHE_DIR: str = f"{DRIVE_MOUNT_ROOT}/_cache/hf"

TOOL_ROOT: Path = Path(__file__).resolve().parent.parent


def _resolve_game_root() -> Path:
    env_dir = os.environ.get("STUDIO_GAME_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    cwd = Path.cwd().resolve()
    if (cwd / "studio.config.json").is_file():
        return cwd
    return TOOL_ROOT


def _load_game_studio_config(game_root: Path) -> dict[str, Any]:
    cfg_path = game_root / "studio.config.json"
    if cfg_path.is_file():
        try:
            data = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except (OSError, json.JSONDecodeError):
            pass
    return {}


REPO_ROOT: Path = _resolve_game_root()
_STUDIO_CFG: dict[str, Any] = _load_game_studio_config(REPO_ROOT)

DEFAULT_PROJECT: str = os.environ.get(
    "STUDIO_PROJECT",
    str(_STUDIO_CFG.get("project") or REPO_ROOT.name or "director-console"),
)
DEFAULT_LEVEL: str = os.environ.get(
    "STUDIO_LEVEL",
    str(_STUDIO_CFG.get("defaultLevel") or "default"),
)
DEFAULT_MODEL_FAMILY: str = "flux3-klein"


def get_local_cache_dir() -> Path:
    """Return the local cache directory for heavy assets (LoRAs, raw textures, Drive maps)."""
    override = os.environ.get("DUNGEON_ASSET_CACHE")
    if override:
        return Path(override).expanduser()
    return Path.home() / ".cache" / "dungeon-assets"


def get_drive_folder_cache_path() -> Path:
    return get_local_cache_dir() / "drive_folders.json"


def get_local_catalog_path() -> Path:
    return get_local_cache_dir() / "catalog.json"


def get_local_lora_dir() -> Path:
    return get_local_cache_dir() / "loras"


def get_local_palette_dir() -> Path:
    return get_local_cache_dir() / "palettes"


def get_local_raw_dir(project: str = DEFAULT_PROJECT, level: str = DEFAULT_LEVEL) -> Path:
    return get_local_cache_dir() / "raw" / project / level


def get_local_raw_audio_dir(project: str = DEFAULT_PROJECT, level: str = DEFAULT_LEVEL) -> Path:
    return get_local_raw_dir(project, level) / "audio"


def local_raw_texture_path(
    output_path: Path,
    project: str = DEFAULT_PROJECT,
    level: str = DEFAULT_LEVEL,
) -> Path:
    """Compute the default local path for preserving a high-res raw texture."""
    stem = output_path.stem
    return get_local_raw_dir(project, level) / f"{stem}_raw.png"


VALID_ASSET_KINDS: tuple[str, ...] = (
    "texture_raw",
    "texture_finished",
    "model_raw_3d",
    "model_gltf",
    "model_bbmodel",
    "palette",
    "lora_style",
    "lora_setting",
    "dataset_style",
    "dataset_setting",
    "ui",
    "audio",
    "audio_raw",
    "font",
    "animation",
)


def resolve_asset_drive_segments(
    kind: str,
    *,
    project: str = DEFAULT_PROJECT,
    level: str = DEFAULT_LEVEL,
    model_family: str = DEFAULT_MODEL_FAMILY,
    subdir: str | None = None,
) -> tuple[str, ...]:
    """Map an asset kind + project/level to its canonical path segments inside My Drive/Assets."""
    mapping: dict[str, tuple[str, ...]] = {
        "texture_raw": ("textures", "raw", project, level),
        "texture_finished": ("textures", "finished", project, level),
        "model_raw_3d": ("models", "raw_3d", project, level),
        "model_gltf": ("models", "lowpoly_gltf", project, level),
        "model_bbmodel": ("models", "bbmodel", project, level),
        "palette": ("palettes", project, level),
        "lora_style": ("loras", "styles", model_family),
        "lora_setting": ("loras", "settings", project, level),
        "dataset_style": ("datasets", "styles"),
        "dataset_setting": ("datasets", project, level),
        "ui": ("ui", project),
        "audio": ("audio", project),
        "audio_raw": ("audio", "raw", project, level),
        "font": ("fonts", project),
        "animation": ("animations", project),
        "cache_hf": ("_cache", "hf"),
    }
    if kind not in mapping:
        raise ValueError(f"Unknown asset kind '{kind}'. Expected one of: {', '.join(sorted(mapping))}")
    base = mapping[kind]
    if subdir:
        extra = tuple(part for part in subdir.strip("/").split("/") if part)
        return base + extra
    return base


def default_init_folder_paths(
    project: str = DEFAULT_PROJECT,
    level: str = DEFAULT_LEVEL,
    model_family: str = DEFAULT_MODEL_FAMILY,
) -> list[tuple[str, ...]]:
    """Return all canonical folders created by `drive_sync.py init`."""
    return [
        ("_cache", "hf"),
        ("palettes", project, level),
        ("loras", "styles", model_family),
        ("loras", "settings", project, level),
        ("datasets", "styles"),
        ("datasets", project, level),
        ("textures", "raw", project, level),
        ("textures", "finished", project, level),
        ("models", "raw_3d", project, level),
        ("models", "lowpoly_gltf", project, level),
        ("models", "bbmodel", project, level),
        ("ui", project),
        ("audio", project),
        ("audio", "raw", project, level),
        ("fonts", project),
        ("animations", project),
    ]


@dataclass(frozen=True)
class SettingPreset:
    name: str
    project: str
    level: str
    style_lora: str | None = "style_retro_albedo_v1.safetensors"
    style_scale: float = 0.75
    style_trigger: str = "dd_albedo"
    setting_lora: str | None = None
    setting_scale: float = 0.65
    setting_trigger: str | None = None
    palette: str | None = None
    model_family: str = DEFAULT_MODEL_FAMILY


BUILTIN_PRESETS: dict[str, SettingPreset] = {
    "retro-style": SettingPreset(
        name="retro-style",
        project=DEFAULT_PROJECT,
        level=DEFAULT_LEVEL,
        style_lora="style_retro_albedo_v1.safetensors",
        style_scale=0.80,
        style_trigger="dd_albedo",
        setting_lora=None,
        setting_scale=0.0,
        setting_trigger=None,
        palette=None,
    ),
    "sunken-nave": SettingPreset(
        name="sunken-nave",
        project="dungeon-delving",
        level="sunken-nave",
        style_lora="style_retro_albedo_v1.safetensors",
        style_scale=0.75,
        style_trigger="dd_albedo",
        setting_lora="setting_sunken_nave_v1.safetensors",
        setting_scale=0.65,
        setting_trigger="sunkennave",
        palette="sunken_nave.png",
    ),
}


def normalize_setting_name(name: str) -> str:
    return name.strip().lower().replace("_", "-")


def load_setting_preset(name: str) -> SettingPreset:
    """Resolve a built-in or user-overridden setting preset from ~/.cache/dungeon-assets/presets.json."""
    key = normalize_setting_name(name)
    presets_file = get_local_cache_dir() / "presets.json"
    if presets_file.is_file():
        data = json.loads(presets_file.read_text(encoding="utf-8"))
        if key in data:
            entry = dict(data[key])
            entry.setdefault("name", key)
            return SettingPreset(**entry)
    if key in BUILTIN_PRESETS:
        return BUILTIN_PRESETS[key]
    available = ", ".join(sorted(BUILTIN_PRESETS.keys()))
    raise KeyError(f"Unknown setting preset '{name}'. Built-in presets: {available}")


def parse_lora_spec(spec: str) -> tuple[str, float]:
    """Parse 'path_or_name[:scale]' into (path_or_name, scale)."""
    spec = spec.strip()
    if ":" in spec:
        head, tail = spec.rsplit(":", 1)
        try:
            scale = float(tail)
            return head, scale
        except ValueError:
            pass
    return spec, 1.0


def resolve_lora_file(
    name_or_path: str,
    *,
    project: str = DEFAULT_PROJECT,
    level: str = DEFAULT_LEVEL,
    model_family: str = DEFAULT_MODEL_FAMILY,
) -> Path | None:
    """Resolve a LoRA path or short filename against local filesystem and ~/.cache/dungeon-assets/loras/."""
    candidate = Path(name_or_path).expanduser()
    if candidate.is_file():
        return candidate

    lora_root = get_local_lora_dir()
    search_candidates = [
        lora_root / name_or_path,
        lora_root / "styles" / model_family / name_or_path,
        lora_root / "settings" / project / level / name_or_path,
    ]
    for path in search_candidates:
        if path.is_file():
            return path

    if lora_root.is_dir():
        for match in sorted(lora_root.rglob(Path(name_or_path).name)):
            if match.is_file():
                return match
    return None


def resolve_palette_file(
    name_or_path: str,
    *,
    project: str = DEFAULT_PROJECT,
    level: str = DEFAULT_LEVEL,
) -> Path | None:
    candidate = Path(name_or_path).expanduser()
    if candidate.is_file():
        return candidate
    for base in (
        REPO_ROOT / "assets" / "palettes",
        REPO_ROOT / "assets",
        get_local_palette_dir() / project / level,
        get_local_palette_dir(),
    ):
        p = base / name_or_path
        if p.is_file():
            return p
    return None


@dataclass
class CatalogEntry:
    drive_path: str
    filename: str
    kind: str
    project: str
    level: str | None = None
    drive_file_id: str | None = None
    local_rel_path: str | None = None
    tier: str | None = None
    model: str | None = None
    prompt: str | None = None
    seed: int | None = None
    loras: list[str] = field(default_factory=list)
    palette: str | None = None
    size_bytes: int | None = None
    tags: list[str] = field(default_factory=list)
    source_type: str | None = None
    license: str | None = None
    author: str | None = None
    source_url: str | None = None
    attribution_required: bool | None = None
    updated_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    def to_dict(self) -> dict[str, Any]:
        return {k: v for k, v in asdict(self).items() if v is not None and v != []}


class AssetCatalog:
    """In-memory representation of My Drive/Assets/catalog.json."""

    SCHEMA_VERSION = 1

    def __init__(self, entries: dict[str, dict[str, Any]] | None = None) -> None:
        self.entries: dict[str, dict[str, Any]] = dict(entries or {})

    @classmethod
    def from_json_text(cls, text: str) -> "AssetCatalog":
        data = json.loads(text)
        raw_items = data.get("assets", [])
        entries: dict[str, dict[str, Any]] = {}
        for item in raw_items:
            key = item.get("drive_path")
            if key:
                entries[key] = item
        return cls(entries)

    @classmethod
    def load(cls, path: Path) -> "AssetCatalog":
        if not path.is_file():
            return cls()
        return cls.from_json_text(path.read_text(encoding="utf-8"))

    def upsert(self, entry: CatalogEntry) -> None:
        self.entries[entry.drive_path] = entry.to_dict()

    def query(
        self,
        *,
        kind: str | None = None,
        project: str | None = None,
        level: str | None = None,
        tag: str | None = None,
        search: str | None = None,
    ) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        needle = search.lower() if search else None
        for key in sorted(self.entries):
            item = self.entries[key]
            if kind and item.get("kind") != kind:
                continue
            if project and item.get("project") != project:
                continue
            if level and item.get("level") != level:
                continue
            if tag and tag not in item.get("tags", []):
                continue
            if needle:
                haystack = " ".join(
                    str(item.get(f, "")) for f in ("filename", "drive_path", "prompt", "tags", "kind")
                ).lower()
                if needle not in haystack:
                    continue
            results.append(item)
        return results

    def to_json_text(self) -> str:
        payload = {
            "schema_version": self.SCHEMA_VERSION,
            "drive_root_id": DRIVE_ASSETS_ROOT_ID,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "asset_count": len(self.entries),
            "assets": [self.entries[k] for k in sorted(self.entries)],
        }
        return json.dumps(payload, indent=2) + "\n"

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(self.to_json_text(), encoding="utf-8")


DEFAULT_PIPELINE_CONFIG: dict[str, Any] = {
    "version": 1,
    "sourcing": {
        "allow_drive_reuse": True,
        "allow_open_source": True,
        "allow_paid_packs": True,
        "allow_ai_generation": True,
        "auto_generate_credits": True,
        "sync_to_drive": True,
        "preferred_licenses": ["CC0-1.0", "MIT", "Apache-2.0", "CC-BY-4.0", "Commercial"],
    },
    "visual": {
        "default_tier": "tier0-opensource",
        "local_model": "flux3-image-klein",
        "gen_size": 512,
        "steps": 16,
        "quantize": 8,
        "style_prefix": "",
        "style_suffix": "",
        "palette": "",
        "loras": [],
        "pixelize": {
            "size": 64,
            "colors": 16,
            "dither": "none",
            "alpha_threshold": 128,
            "auto_cutout_bg": False,
        },
        "sprite_packer": {
            "cell_w": 48,
            "cell_h": 48,
            "cols": 4,
            "foot_margin": 2,
            "target_height": 36,
            "alpha_threshold": 128,
            "auto_cutout_bg": True,
            "align": "foot",
        },
    },
    "audio": {
        "default_tier": "tier0-opensource",
        "candidates": 2,
        "foley_suffix": "close mic studio foley, atonal, no music, no chime",
        "presets": {
            "ui": {"mode": "sfx", "max_duration": 0.22, "target_lufs": -16.0, "highpass_hz": 80.0, "lowpass_hz": 4000.0, "fade_in_sec": 0.0, "fade_out_sec": 0.05, "trim_silence": True},
            "whoosh_light": {"mode": "sfx", "max_duration": 0.28, "target_lufs": -15.0, "highpass_hz": 100.0, "lowpass_hz": 7500.0, "fade_in_sec": 0.0, "fade_out_sec": 0.06, "trim_silence": True},
            "whoosh_heavy": {"mode": "sfx", "max_duration": 0.44, "target_lufs": -14.0, "highpass_hz": 35.0, "lowpass_hz": 3400.0, "fade_in_sec": 0.0, "fade_out_sec": 0.09, "trim_silence": True},
            "impact_dry": {"mode": "sfx", "max_duration": 0.30, "target_lufs": -13.5, "highpass_hz": 60.0, "lowpass_hz": 8000.0, "fade_in_sec": 0.0, "fade_out_sec": 0.06, "trim_silence": True},
            "impact_sub": {"mode": "sfx", "max_duration": 0.28, "target_lufs": -13.0, "highpass_hz": 30.0, "lowpass_hz": 2400.0, "fade_in_sec": 0.0, "fade_out_sec": 0.06, "trim_silence": True},
            "impact_metal": {"mode": "sfx", "max_duration": 0.65, "target_lufs": -13.0, "highpass_hz": 140.0, "lowpass_hz": 10500.0, "fade_in_sec": 0.0, "fade_out_sec": 0.11, "trim_silence": True},
            "vocal": {"mode": "sfx", "max_duration": 1.60, "target_lufs": -13.0, "highpass_hz": 60.0, "lowpass_hz": 9500.0, "fade_in_sec": 0.015, "fade_out_sec": 0.12, "trim_silence": True},
            "ambience": {"mode": "sfx", "max_duration": None, "target_lufs": -22.0, "highpass_hz": 35.0, "lowpass_hz": 8500.0, "fade_in_sec": 0.0, "fade_out_sec": 0.06, "loop_crossfade": 3.0, "trim_silence": True},
            "music": {"mode": "music", "max_duration": None, "target_lufs": -16.0, "highpass_hz": 30.0, "lowpass_hz": None, "fade_in_sec": 0.0, "fade_out_sec": 0.0, "crossfade_sec": 4.0, "trim_edges": True},
        },
    },
    "target_tiers": {
        "visual": [
            {"value": "tier0-drive", "label": "Source: Reuse from Drive Catalog", "enabled": True, "kind": "source_drive"},
            {"value": "tier0-opensource", "label": "Source: Find Open-Source / CC0", "enabled": True, "kind": "source_open"},
            {"value": "tier0-paid", "label": "Source: Scout Paid Pack (itch/store)", "enabled": True, "kind": "source_paid"},
            {"value": "tier1-mflux", "label": "Gen Tier 1: Local mflux + LoRA", "enabled": True, "kind": "ai_gen"},
            {"value": "tier2-colab", "label": "Gen Tier 2: Colab LoRA / Batch", "enabled": True, "kind": "ai_gen"},
            {"value": "tier3-nano-banana", "label": "Gen Tier 3: Nano Banana 3", "enabled": True, "kind": "ai_gen"},
            {"value": "pixelize-cutout", "label": "Finish: pixelize.py / Cutout", "enabled": True, "kind": "finish"},
            {"value": "pack-spritesheet", "label": "Finish: pack_spritesheet.py", "enabled": True, "kind": "finish"},
        ],
        "audio": [
            {"value": "tier0-drive", "label": "Source: Reuse from Drive Catalog", "enabled": True, "kind": "source_drive"},
            {"value": "tier0-opensource", "label": "Source: Find Open-Source / CC0 Foley", "enabled": True, "kind": "source_open"},
            {"value": "tier0-paid", "label": "Source: Scout Paid Audio Pack", "enabled": True, "kind": "source_paid"},
            {"value": "tier1-dsp", "label": "Finish Tier 1: Local ffmpeg DSP / Layer", "enabled": True, "kind": "finish"},
            {"value": "tier2-tangoflux", "label": "Gen Tier 2: Colab TangoFlux Multi-Seed", "enabled": True, "kind": "ai_gen"},
            {"value": "tier2-acestep", "label": "Gen Tier 2: Colab ACE-Step Music Loop", "enabled": True, "kind": "ai_gen"},
            {"value": "tier3-lyria", "label": "Gen Tier 3: Lyria 3.5 Score", "enabled": True, "kind": "ai_gen"},
            {"value": "tier3-tts", "label": "Gen Tier 3: Gemini TTS Vocal", "enabled": True, "kind": "ai_gen"},
        ],
        "model": [
            {"value": "tier0-drive", "label": "Source: Reuse from Drive Catalog", "enabled": True, "kind": "source_drive"},
            {"value": "tier0-opensource", "label": "Source: Open-Source CC0 3D Model", "enabled": True, "kind": "source_open"},
            {"value": "tier0-paid", "label": "Source: Scout Paid 3D Pack", "enabled": True, "kind": "source_paid"},
            {"value": "blockbench", "label": "Finish: Blockbench MCP Cleanup / UV", "enabled": True, "kind": "finish"},
            {"value": "tier2-trellis", "label": "Gen Tier 2: TRELLIS.2 Image-to-3D", "enabled": True, "kind": "ai_gen"},
            {"value": "tier3-concept", "label": "Gen Tier 3: Concept -> Image-to-3D", "enabled": True, "kind": "ai_gen"},
        ],
    },
}


def _deep_merge_dict(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    out = json.loads(json.dumps(base))
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge_dict(out[k], v)
        else:
            out[k] = v
    return out


def load_pipeline_config(game_root: Path | None = None) -> dict[str, Any]:
    """Load `<game-dir>/pipeline.config.json` merged with canonical studio defaults."""
    root = (game_root or REPO_ROOT).resolve()
    cfg_path = root / "pipeline.config.json"
    if cfg_path.is_file():
        try:
            raw = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                return _deep_merge_dict(DEFAULT_PIPELINE_CONFIG, raw)
        except (OSError, json.JSONDecodeError):
            pass
    return json.loads(json.dumps(DEFAULT_PIPELINE_CONFIG))


def generate_credits_markdown(provenance_path: Path, out_path: Path | None = None) -> str:
    """Build a deterministic `assets/CREDITS.md` file from `assets/provenance.json`."""
    entries: dict[str, dict[str, Any]] = {}
    if provenance_path.is_file():
        try:
            data = json.loads(provenance_path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("assets"), dict):
                entries = data["assets"]
        except (OSError, json.JSONDecodeError):
            entries = {}

    lines = [
        "# Asset Credits & Provenance",
        "",
        "Generated automatically from `assets/provenance.json`.",
        "",
    ]
    if not entries:
        lines.append("_No external or ingested asset provenance records logged yet._")
    else:
        by_pack: dict[str, list[tuple[str, dict[str, Any]]]] = {}
        for rel, meta in sorted(entries.items()):
            pack = str(meta.get("pack_name") or meta.get("author") or meta.get("source_type") or "Other")
            by_pack.setdefault(pack, []).append((rel, meta))

        for pack_name, group in sorted(by_pack.items()):
            sample = group[0][1]
            author = sample.get("author") or "Unknown"
            lic = sample.get("license") or sample.get("source_type") or "Unspecified"
            url = sample.get("source_url") or ""
            attr = " (Attribution Required)" if sample.get("attribution_required") else ""
            header = f"## {pack_name}"
            lines.append(header)
            lines.append(f"- **Author:** {author}")
            lines.append(f"- **License:** `{lic}`{attr}")
            if url:
                lines.append(f"- **Source:** {url}")
            lines.append(f"- **Assets ({len(group)}):** " + ", ".join(f"`{rel}`" for rel, _ in group))
            lines.append("")

    md = "\n".join(lines).rstrip() + "\n"
    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = out_path.with_suffix(".md.tmp")
        tmp.write_text(md, encoding="utf-8")
        os.replace(tmp, out_path)
    return md
