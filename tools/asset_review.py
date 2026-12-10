#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow"]
# ///
"""Multi-project Director's Console wrapper around indie-game-studio's asset_review.py.

Features over the base script:
  - Accepts --game-dir <path> (or STUDIO_GAME_DIR env) to target any external game repo.
  - Defaults ledger to <game-dir>/docs/review_ledger.json (or studio.config.json ledgerPath).
  - Preserves extra Director's Console top-level ledger keys (`level_pins`,
    `animation_reviews`, `combat_reviews`) across atomic saves so CLI scans never
    clobber spatial/animation/combat review entries.
  - Adds `scan-json` and `waveform` utility subcommands used by the Studio API sidecar.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
TOOL_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from pipeline_config import (  # noqa: E402
    DEFAULT_LEVEL,
    DEFAULT_PROJECT,
    get_local_raw_dir,
)

LOCAL_PLUGIN_SCRIPT = (
    TOOL_ROOT / "plugin" / "skills" / "asset-review-gate" / "scripts" / "asset_review.py"
)
GLOBAL_PLUGIN_SCRIPT = (
    Path.home()
    / ".gemini"
    / "config"
    / "plugins"
    / "indie-game-studio"
    / "skills"
    / "asset-review-gate"
    / "scripts"
    / "asset_review.py"
)

EXTRA_LEDGER_DEFAULTS: dict[str, Any] = {
    "general_feedback": "",
    "animation_reviews": {},
    "level_pins": [],
    "level_entity_reviews": {},
    "level_general_feedback": {},
    "combat_reviews": {},
    "capture_reviews": {},
    "data_reviews": {},
    "design_reviews": {},
    "simulation_reviews": {},
    "narrative_reviews": {},
    "perf_reviews": {},
    "custom_reviews": {},
}


def _load_core():
    script_path = LOCAL_PLUGIN_SCRIPT if LOCAL_PLUGIN_SCRIPT.is_file() else GLOBAL_PLUGIN_SCRIPT
    if not script_path.is_file():
        raise FileNotFoundError(
            f"Missing asset_review.py at {LOCAL_PLUGIN_SCRIPT} or {GLOBAL_PLUGIN_SCRIPT}."
        )
    spec = importlib.util.spec_from_file_location("director_console_asset_review_core", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)

    # Extend REF_SCAN_EXTS with Rust/RON/WGSL for Bevy projects
    mod.REF_SCAN_EXTS = set(mod.REF_SCAN_EXTS) | {".ron", ".rs", ".wgsl"}
    mod.REF_SCAN_DIRS = tuple(dict.fromkeys((*mod.REF_SCAN_DIRS, "crates", "data", "assets")))

    # Monkey-patch load_ledger & save_ledger to preserve Director's Console sections atomically
    orig_load = mod.load_ledger

    def patched_load_ledger(ledger_path: Path) -> dict[str, Any]:
        data = orig_load(ledger_path)
        for k, default_val in EXTRA_LEDGER_DEFAULTS.items():
            if k not in data:
                if isinstance(default_val, list):
                    data[k] = []
                elif isinstance(default_val, dict):
                    data[k] = {}
                else:
                    data[k] = default_val
        return data

    def patched_save_ledger(ledger_path: Path, ledger: dict[str, Any]) -> None:
        existing_extras: dict[str, Any] = {}
        if ledger_path.is_file():
            try:
                on_disk = json.loads(ledger_path.read_text(encoding="utf-8"))
                if isinstance(on_disk, dict):
                    for k in EXTRA_LEDGER_DEFAULTS:
                        if k in on_disk:
                            existing_extras[k] = on_disk[k]
            except (OSError, json.JSONDecodeError):
                pass

        ledger_path.parent.mkdir(parents=True, exist_ok=True)
        ledger["version"] = mod.LEDGER_VERSION
        ledger["updated_at"] = mod.utc_now_iso()
        sorted_assets = dict(sorted(ledger.get("assets", {}).items()))
        payload: dict[str, Any] = {
            "version": mod.LEDGER_VERSION,
            "updated_at": ledger["updated_at"],
            "tool_feedback": str(ledger.get("tool_feedback") or ""),
            "assets": sorted_assets,
        }
        for k, default_val in EXTRA_LEDGER_DEFAULTS.items():
            if k in ledger:
                payload[k] = ledger[k]
            elif k in existing_extras:
                payload[k] = existing_extras[k]
            elif isinstance(default_val, list):
                payload[k] = []
            elif isinstance(default_val, dict):
                payload[k] = {}
            else:
                payload[k] = default_val

        tmp_path = ledger_path.with_suffix(ledger_path.suffix + ".tmp")
        tmp_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.replace(tmp_path, ledger_path)

    mod.load_ledger = patched_load_ledger
    mod.save_ledger = patched_save_ledger
    return mod


core = _load_core()

# Re-export core API
LEDGER_VERSION = core.LEDGER_VERSION
ReviewAppState = core.ReviewAppState
apply_verdict = core.apply_verdict
create_server = core.create_server
extract_waveform = core.extract_waveform
format_summary = core.format_summary
load_ledger = core.load_ledger
parse_gltf_metadata = core.parse_gltf_metadata
resolve_safe_file = core.resolve_safe_file
save_ledger = core.save_ledger
scan_assets = core.scan_assets


def _resolve_game_defaults(game_dir: Path | None) -> tuple[Path, Path, Path, Path | None, Path | None]:
    root = (game_dir or Path(os.environ.get("STUDIO_GAME_DIR") or Path.cwd())).expanduser().resolve()
    cfg: dict[str, Any] = {}
    cfg_path = root / "studio.config.json"
    if cfg_path.is_file():
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            cfg = {}

    project = str(cfg.get("project") or root.name or DEFAULT_PROJECT)
    level = str(cfg.get("defaultLevel") or DEFAULT_LEVEL)
    assets_dir = (root / str(cfg.get("assetsDir") or "assets")).resolve()
    ledger_path = (root / str(cfg.get("ledgerPath") or "docs/review_ledger.json")).resolve()

    raw_cfg = cfg.get("rawDir")
    raw_dir = Path(raw_cfg).expanduser().resolve() if raw_cfg else get_local_raw_dir(project, level)
    if not raw_dir.is_dir():
        raw_dir = None

    staging_cfg = cfg.get("stagingDir")
    staging_dir = (root / str(staging_cfg)).resolve() if staging_cfg else (root / "assets" / "_staging")
    if not staging_dir.is_dir():
        staging_dir = None

    return root, assets_dir, ledger_path, raw_dir, staging_dir


def _run_scan_json(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="asset_review.py scan-json")
    parser.add_argument("--game-dir", type=Path, default=None)
    parser.add_argument("--scope", choices=("all", "changed"), default="all")
    parser.add_argument("--staging", type=Path, default=None)
    parser.add_argument("--no-persist", action="store_true")
    args = parser.parse_args(argv)

    root, assets_dir, ledger_path, raw_dir, default_staging = _resolve_game_defaults(args.game_dir)
    staging_dir = args.staging.resolve() if args.staging and args.staging.is_dir() else default_staging
    ledger, items = core.scan_assets(
        project_root=root,
        assets_dir=assets_dir,
        ledger_path=ledger_path,
        raw_dir=raw_dir,
        staging_dir=staging_dir,
        scope=args.scope,
        persist=not args.no_persist,
    )
    print(json.dumps({"ledger": ledger, "items": items}, ensure_ascii=False))
    return 0


def _run_waveform(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="asset_review.py waveform")
    parser.add_argument("file", type=Path)
    args = parser.parse_args(argv)
    wf = core.extract_waveform(args.file.resolve())
    print(json.dumps(wf, ensure_ascii=False))
    return 0


def _extract_game_dir(argv: list[str]) -> tuple[Path | None, list[str]]:
    out: list[str] = []
    game_dir: Path | None = None
    i = 0
    while i < len(argv):
        if argv[i] == "--game-dir" and i + 1 < len(argv):
            game_dir = Path(argv[i + 1])
            i += 2
        elif argv[i].startswith("--game-dir="):
            game_dir = Path(argv[i].split("=", 1)[1])
            i += 1
        else:
            out.append(argv[i])
            i += 1
    return game_dir, out


def _inject_project_defaults(argv: list[str]) -> list[str]:
    if not argv or argv[0] in ("-h", "--help"):
        return argv
    game_dir, cleaned = _extract_game_dir(argv)
    cmd = cleaned[0]
    rest = list(cleaned[1:])
    root, assets_dir, ledger_path, raw_dir, staging_dir = _resolve_game_defaults(game_dir)

    if "--project-root" not in rest:
        rest.extend(["--project-root", str(root)])
    if "--assets-dir" not in rest:
        rest.extend(["--assets-dir", str(assets_dir)])
    if "--raw-dir" not in rest and raw_dir is not None:
        rest.extend(["--raw-dir", str(raw_dir)])
    if "--staging" not in rest and staging_dir is not None:
        rest.extend(["--staging", str(staging_dir)])
    if "--ledger" not in rest:
        rest.extend(["--ledger", str(ledger_path)])
    return [cmd, *rest]


def main(argv: list[str] | None = None) -> int:
    raw = list(sys.argv[1:] if argv is None else argv)
    if raw and raw[0] == "scan-json":
        return _run_scan_json(raw[1:])
    if raw and raw[0] == "waveform":
        return _run_waveform(raw[1:])
    effective = _inject_project_defaults(raw)
    return int(core.main(effective))


if __name__ == "__main__":
    raise SystemExit(main())
