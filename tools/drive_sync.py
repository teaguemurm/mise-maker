#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Synchronize local project assets, LoRAs, and raw renders with My Drive/Assets."""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from pipeline_config import (  # noqa: E402
    AssetCatalog,
    CatalogEntry,
    DEFAULT_LEVEL,
    DEFAULT_MODEL_FAMILY,
    DEFAULT_PROJECT,
    DRIVE_ASSETS_ROOT_ID,
    REPO_ROOT,
    VALID_ASSET_KINDS,
    default_init_folder_paths,
    get_drive_folder_cache_path,
    get_local_catalog_path,
    get_local_lora_dir,
    get_local_palette_dir,
    resolve_asset_drive_segments,
)

FOLDER_MIME = "application/vnd.google-apps.folder"
IGNORED_SUFFIXES = (".import", ".uid")
IGNORED_NAMES = (".DS_Store", "Thumbs.db")


class GDriveError(RuntimeError):
    pass


class GDriveClient:
    """Thin wrapper around the authenticated `gdrive` CLI with per-run listing cache."""

    def __init__(self, root_id: str = DRIVE_ASSETS_ROOT_ID, dry_run: bool = False) -> None:
        self.root_id = root_id
        self.dry_run = dry_run
        self._gdrive_bin = self._find_gdrive()
        self._folder_cache: dict[str, str] = self._load_folder_cache()
        self._folder_cache[""] = self.root_id
        self._ls_cache: dict[str, list[dict[str, Any]]] = {}

    @staticmethod
    def _find_gdrive() -> str:
        exe = shutil.which("gdrive")
        if exe:
            return exe
        raise GDriveError(
            "Could not find `gdrive` on PATH. Ensure the Google Drive plugin CLI is installed and signed in."
        )

    def _load_folder_cache(self) -> dict[str, str]:
        path = get_drive_folder_cache_path()
        if path.is_file():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if data.get("root_id") == self.root_id and isinstance(data.get("folders"), dict):
                    return dict(data["folders"])
            except json.JSONDecodeError:
                pass
        return {}

    def save_folder_cache(self) -> None:
        if self.dry_run:
            return
        path = get_drive_folder_cache_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"root_id": self.root_id, "folders": dict(sorted(self._folder_cache.items()))}
        path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

    def _run_with_retry(self, cmd: list[str], *, max_attempts: int = 6) -> subprocess.CompletedProcess[str]:
        delay = 2.0
        for attempt in range(1, max_attempts + 1):
            proc = subprocess.run(cmd, capture_output=True, text=True)
            if proc.returncode == 0:
                return proc
            err = (proc.stderr or proc.stdout).strip()
            transient = any(
                tok in err
                for tok in ("RATE_LIMIT_EXCEEDED", "rateLimitExceeded", "userRateLimitExceeded", "Error 429", "Error 500", "Error 503")
            )
            if transient and attempt < max_attempts:
                print(f"[drive] Rate-limited (attempt {attempt}/{max_attempts}); retrying in {delay:.0f}s...", file=sys.stderr)
                time.sleep(delay)
                delay = min(delay * 2.0, 30.0)
                continue
            raise GDriveError(f"`{' '.join(cmd)}` failed (exit {proc.returncode}): {err}")
        raise GDriveError(f"`{' '.join(cmd)}` failed after {max_attempts} attempts.")

    def _run_json(self, args: list[str]) -> Any:
        cmd = [self._gdrive_bin, *args, "--json"]
        proc = self._run_with_retry(cmd)
        stdout = proc.stdout.strip()
        if not stdout:
            return None
        return json.loads(stdout)

    def _run_mutate_id(self, args: list[str]) -> str | None:
        cmd = [self._gdrive_bin, *args]
        proc = self._run_with_retry(cmd)
        text = (proc.stdout or "") + "\n" + (proc.stderr or "")
        stripped = proc.stdout.strip()
        if stripped.startswith("{"):
            try:
                data = json.loads(stripped)
                if isinstance(data, dict) and data.get("id"):
                    return str(data["id"])
            except json.JSONDecodeError:
                pass
        match = re.search(r"\bID:\s*([A-Za-z0-9_-]+)", text)
        if match:
            return match.group(1)
        return None

    def list_folder(self, folder_id: str, *, force_refresh: bool = False) -> list[dict[str, Any]]:
        if not force_refresh and folder_id in self._ls_cache:
            return self._ls_cache[folder_id]
        items = self._run_json(["readonly", "ls", folder_id, "--max", "0"]) or []
        if not isinstance(items, list):
            items = [items]
        self._ls_cache[folder_id] = items
        return items

    def ensure_folder_path(self, segments: tuple[str, ...]) -> str:
        """Resolve or create nested folders under root_id, returning the leaf folder ID."""
        if not segments:
            return self.root_id

        current_id = self.root_id
        built: list[str] = []
        for seg in segments:
            built.append(seg)
            rel_key = "/".join(built)
            if rel_key in self._folder_cache:
                current_id = self._folder_cache[rel_key]
                continue

            if self.dry_run and current_id.startswith("DRYRUN:"):
                current_id = f"DRYRUN:{rel_key}"
                self._folder_cache[rel_key] = current_id
                continue

            existing_items = self.list_folder(current_id)
            match = next(
                (
                    item
                    for item in existing_items
                    if item.get("name") == seg and item.get("mimeType") == FOLDER_MIME
                ),
                None,
            )
            if match:
                current_id = str(match["id"])
            else:
                if self.dry_run:
                    print(f"[dry-run] mkdir My Drive/Assets/{rel_key}")
                    current_id = f"DRYRUN:{rel_key}"
                else:
                    parent_id_before = current_id
                    created_id = self._run_mutate_id(["mutate", "mkdir", seg, "--parent", parent_id_before])
                    if not created_id:
                        refreshed = self.list_folder(parent_id_before, force_refresh=True)
                        found = next(
                            (i for i in refreshed if i.get("name") == seg and i.get("mimeType") == FOLDER_MIME),
                            None,
                        )
                        if not found:
                            raise GDriveError(f"Created folder '{seg}' but could not resolve its ID.")
                        created_id = str(found["id"])
                    current_id = created_id
                    self._ls_cache.setdefault(parent_id_before, []).append(
                        {"id": current_id, "name": seg, "mimeType": FOLDER_MIME}
                    )
                    self._ls_cache[current_id] = []
            self._folder_cache[rel_key] = current_id

        return current_id

    def upload_or_update_file(
        self,
        local_path: Path,
        parent_segments: tuple[str, ...],
        *,
        force_update: bool = False,
    ) -> tuple[str, str]:
        """Idempotently upload a file to parent_segments.

        Returns (file_id, status) where status is 'uploaded', 'updated', 'skipped', or 'dry-run'.
        """
        parent_id = self.ensure_folder_path(parent_segments)
        name = local_path.name
        local_size = local_path.stat().st_size
        rel_display = "/".join((*parent_segments, name))

        if self.dry_run:
            if parent_id.startswith("DRYRUN:"):
                return f"DRYRUN:{rel_display}", "dry-run"
            existing = next(
                (i for i in self.list_folder(parent_id) if i.get("name") == name and i.get("mimeType") != FOLDER_MIME),
                None,
            )
            if existing and not force_update and str(existing.get("size", "")) == str(local_size):
                return str(existing["id"]), "skipped"
            return (str(existing["id"]) if existing else f"DRYRUN:{rel_display}"), ("update-dry-run" if existing else "upload-dry-run")

        items = self.list_folder(parent_id)
        existing = next(
            (i for i in items if i.get("name") == name and i.get("mimeType") != FOLDER_MIME),
            None,
        )
        if existing:
            file_id = str(existing["id"])
            remote_size = existing.get("size")
            if not force_update and remote_size is not None and int(remote_size) == local_size:
                return file_id, "skipped"
            self._run_mutate_id(["mutate", "update", file_id, str(local_path)])
            existing["size"] = str(local_size)
            return file_id, "updated"

        file_id = self._run_mutate_id(["mutate", "upload", str(local_path), "--parent", parent_id])
        if not file_id:
            refreshed = self.list_folder(parent_id, force_refresh=True)
            found = next((i for i in refreshed if i.get("name") == name and i.get("mimeType") != FOLDER_MIME), None)
            if not found:
                raise GDriveError(f"Uploaded '{name}' but could not resolve its Drive ID.")
            file_id = str(found["id"])
        items.append({"id": file_id, "name": name, "mimeType": "", "size": str(local_size)})
        return file_id, "uploaded"

    def download_file(self, file_id: str, dest: Path) -> None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        cmd = [self._gdrive_bin, "readonly", "download", file_id, "--out", str(dest)]
        self._run_with_retry(cmd)

    def pull_catalog(self) -> AssetCatalog:
        local_path = get_local_catalog_path()
        items = self.list_folder(self.root_id)
        remote = next((i for i in items if i.get("name") == "catalog.json"), None)
        if remote:
            self.download_file(str(remote["id"]), local_path)
            return AssetCatalog.load(local_path)
        return AssetCatalog.load(local_path)

    def push_catalog(self, catalog: AssetCatalog) -> str:
        local_path = get_local_catalog_path()
        catalog.save(local_path)
        if self.dry_run:
            return "DRYRUN:catalog.json"
        file_id, _ = self.upload_or_update_file(local_path, (), force_update=True)
        return file_id


def discover_existing_repo_assets(
    repo_root: Path = REPO_ROOT,
    *,
    project: str = DEFAULT_PROJECT,
    level: str = DEFAULT_LEVEL,
) -> list[dict[str, Any]]:
    """Scan assets/ and produce upload plans for every generated/project asset."""
    assets_dir = repo_root / "assets"
    if not assets_dir.is_dir():
        return []

    plans: list[dict[str, Any]] = []
    for path in sorted(assets_dir.rglob("*")):
        if not path.is_file():
            continue
        if path.name in IGNORED_NAMES or path.suffix.lower() in IGNORED_SUFFIXES:
            continue

        rel = path.relative_to(assets_dir)
        parts = rel.parts
        top = parts[0]

        kind: str
        subdir: str | None = None
        asset_level: str | None = None

        if top == "textures":
            kind = "texture_finished"
            asset_level = level
            if len(parts) > 2:
                subdir = "/".join(parts[1:-1])
        elif top == "models":
            asset_level = level
            if len(parts) >= 2 and parts[1] == "src":
                kind = "model_bbmodel"
                if len(parts) > 3:
                    subdir = "/".join(parts[2:-1])
            else:
                kind = "model_gltf"
                if len(parts) > 2:
                    subdir = "/".join(parts[1:-1])
        elif top == "ui":
            kind = "ui"
            if len(parts) > 2:
                subdir = "/".join(parts[1:-1])
        elif top == "audio":
            kind = "audio"
            if len(parts) > 2:
                subdir = "/".join(parts[1:-1])
        elif top == "fonts":
            kind = "font"
            if len(parts) > 2:
                subdir = "/".join(parts[1:-1])
        elif top == "animations":
            kind = "animation"
            if len(parts) > 2:
                subdir = "/".join(parts[1:-1])
        elif top == "palettes":
            kind = "palette"
            asset_level = level
        else:
            continue

        segments = resolve_asset_drive_segments(
            kind,
            project=project,
            level=level,
            subdir=subdir,
        )
        plans.append(
            {
                "local_path": path,
                "local_rel_path": str(path.relative_to(repo_root)),
                "kind": kind,
                "project": project,
                "level": asset_level,
                "segments": segments,
                "drive_path": "/".join((*segments, path.name)),
            }
        )
    return plans


def cmd_init(args: argparse.Namespace) -> int:
    client = GDriveClient(dry_run=args.dry_run)
    folders = default_init_folder_paths(
        project=args.project,
        level=args.level,
        model_family=args.model_family,
    )
    for segs in folders:
        fid = client.ensure_folder_path(segs)
        print(f"OK  My Drive/Assets/{'/'.join(segs)}  ({fid})")

    catalog = AssetCatalog.load(get_local_catalog_path()) if args.dry_run else client.pull_catalog()
    cat_id = client.push_catalog(catalog)
    client.save_folder_cache()
    print(f"OK  My Drive/Assets/catalog.json  ({cat_id}, {len(catalog.entries)} indexed assets)")
    return 0


def cmd_migrate_existing(args: argparse.Namespace) -> int:
    client = GDriveClient(dry_run=args.dry_run)
    plans = discover_existing_repo_assets(
        REPO_ROOT,
        project=args.project,
        level=args.level,
    )
    if not plans:
        print("No existing assets found under assets/.")
        return 0

    catalog = AssetCatalog.load(get_local_catalog_path()) if args.dry_run else client.pull_catalog()
    counts = {"uploaded": 0, "updated": 0, "skipped": 0, "dry-run": 0}

    for idx, plan in enumerate(plans, start=1):
        local_path: Path = plan["local_path"]
        file_id, status = client.upload_or_update_file(
            local_path,
            plan["segments"],
            force_update=args.force,
        )
        bucket = "dry-run" if "dry-run" in status else status
        counts[bucket] = counts.get(bucket, 0) + 1
        print(f"[{idx:3d}/{len(plans)}] {status:14s} {plan['local_rel_path']} -> Assets/{plan['drive_path']}")

        if not args.dry_run:
            catalog.upsert(
                CatalogEntry(
                    drive_path=plan["drive_path"],
                    filename=local_path.name,
                    kind=plan["kind"],
                    project=plan["project"],
                    level=plan["level"],
                    drive_file_id=file_id,
                    local_rel_path=plan["local_rel_path"],
                    tier="migrated",
                    size_bytes=local_path.stat().st_size,
                    tags=[plan["project"], *( [plan["level"]] if plan["level"] else [] )],
                )
            )

    if not args.dry_run:
        client.push_catalog(catalog)
        client.save_folder_cache()

    print(
        f"Migration complete: {len(plans)} total "
        f"(uploaded={counts['uploaded']}, updated={counts['updated']}, "
        f"skipped={counts['skipped']}, dry_run={counts['dry-run']})."
    )
    return 0


def cmd_push(args: argparse.Namespace) -> int:
    target = args.path.expanduser().resolve()
    if not target.exists():
        print(f"Error: path not found: {target}", file=sys.stderr)
        return 2

    files = sorted(p for p in target.rglob("*") if p.is_file() and p.name not in IGNORED_NAMES) if target.is_dir() else [target]
    if not files:
        print("No files to upload.")
        return 0

    client = GDriveClient(dry_run=args.dry_run)
    catalog = AssetCatalog.load(get_local_catalog_path()) if args.dry_run else client.pull_catalog()
    segments = resolve_asset_drive_segments(
        args.kind,
        project=args.project,
        level=args.level,
        model_family=args.model_family,
        subdir=args.subdir,
    )

    for file_path in files:
        rel_segs = segments
        if target.is_dir():
            rel_parent = file_path.relative_to(target).parent
            if str(rel_parent) != ".":
                rel_segs = segments + rel_parent.parts
        file_id, status = client.upload_or_update_file(file_path, rel_segs, force_update=args.force)
        drive_path = "/".join((*rel_segs, file_path.name))
        print(f"{status:14s} {file_path} -> Assets/{drive_path} ({file_id})")

        local_rel: str | None = None
        try:
            local_rel = str(file_path.relative_to(REPO_ROOT))
        except ValueError:
            pass

        if not args.dry_run:
            catalog.upsert(
                CatalogEntry(
                    drive_path=drive_path,
                    filename=file_path.name,
                    kind=args.kind,
                    project=args.project,
                    level=args.level if args.kind not in ("ui", "audio", "font", "animation", "lora_style", "dataset_style") else None,
                    drive_file_id=file_id,
                    local_rel_path=local_rel,
                    tier=args.tier,
                    model=args.model,
                    prompt=args.prompt,
                    seed=args.seed,
                    loras=list(args.lora or []),
                    palette=args.palette,
                    size_bytes=file_path.stat().st_size,
                    tags=list(args.tag or []),
                )
            )

    if not args.dry_run:
        client.push_catalog(catalog)
        client.save_folder_cache()
    return 0


def cmd_pull_loras(args: argparse.Namespace) -> int:
    client = GDriveClient(dry_run=args.dry_run)
    targets: list[tuple[tuple[str, ...], Path]] = [
        (("loras", "styles", args.model_family), get_local_lora_dir() / "styles" / args.model_family),
        (("loras", "settings", args.project, args.level), get_local_lora_dir() / "settings" / args.project / args.level),
    ]
    if args.include_palettes:
        targets.append((("palettes", args.project, args.level), get_local_palette_dir() / args.project / args.level))

    downloaded = 0
    for segs, local_dir in targets:
        folder_id = client.ensure_folder_path(segs)
        if folder_id.startswith("DRYRUN:"):
            continue
        items = client.list_folder(folder_id)
        for item in items:
            if item.get("mimeType") == FOLDER_MIME:
                continue
            name = str(item["name"])
            if not (name.endswith(".safetensors") or name.endswith(".json") or name.endswith(".png")):
                continue
            dest = local_dir / name
            remote_size = int(item["size"]) if item.get("size") is not None else None
            if dest.is_file() and remote_size is not None and dest.stat().st_size == remote_size and not args.force:
                print(f"skipped        {dest}")
                continue
            if args.dry_run:
                print(f"[dry-run] pull Assets/{'/'.join((*segs, name))} -> {dest}")
            else:
                client.download_file(str(item["id"]), dest)
                print(f"downloaded     Assets/{'/'.join((*segs, name))} -> {dest}")
                downloaded += 1

    client.save_folder_cache()
    print(f"Pull complete ({downloaded} downloaded).")
    return 0


def cmd_list(args: argparse.Namespace) -> int:
    local_path = get_local_catalog_path()
    if args.refresh or not local_path.is_file():
        client = GDriveClient()
        catalog = client.pull_catalog()
    else:
        catalog = AssetCatalog.load(local_path)

    matches = catalog.query(
        kind=args.kind,
        project=args.project,
        level=args.level,
        tag=args.tag,
        search=args.search,
    )
    if args.json:
        print(json.dumps(matches, indent=2))
        return 0
    if not matches:
        print("No matching catalog entries.")
        return 0
    for item in matches:
        size = f"{item['size_bytes']}B" if "size_bytes" in item else "?"
        print(f"{item['kind']:16s} {size:>9s}  Assets/{item['drive_path']}")
    print(f"\nTotal: {len(matches)} asset(s)")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Sync generated assets, raw renders, and LoRAs with My Drive/Assets."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_init = sub.add_parser("init", help="Create canonical folder structure in My Drive/Assets.")
    p_init.add_argument("--project", default=DEFAULT_PROJECT)
    p_init.add_argument("--level", default=DEFAULT_LEVEL)
    p_init.add_argument("--model-family", default=DEFAULT_MODEL_FAMILY)
    p_init.add_argument("--dry-run", action="store_true")
    p_init.set_defaults(func=cmd_init)

    p_mig = sub.add_parser("migrate-existing", help="Upload all existing assets/ files into My Drive/Assets.")
    p_mig.add_argument("--project", default=DEFAULT_PROJECT)
    p_mig.add_argument("--level", default=DEFAULT_LEVEL)
    p_mig.add_argument("--force", action="store_true", help="Re-upload even if file size matches.")
    p_mig.add_argument("--dry-run", action="store_true")
    p_mig.set_defaults(func=cmd_migrate_existing)

    p_push = sub.add_parser("push", help="Upload a file or directory to its canonical My Drive/Assets folder.")
    p_push.add_argument("path", type=Path, help="Local file or directory to upload.")
    p_push.add_argument("--kind", required=True, choices=VALID_ASSET_KINDS)
    p_push.add_argument("--project", default=DEFAULT_PROJECT)
    p_push.add_argument("--level", default=DEFAULT_LEVEL)
    p_push.add_argument("--model-family", default=DEFAULT_MODEL_FAMILY)
    p_push.add_argument("--subdir", default=None)
    p_push.add_argument("--tier", default=None, help="Generator tier (tier1-local, tier2-colab, tier3-nano-banana).")
    p_push.add_argument("--model", default=None)
    p_push.add_argument("--prompt", default=None)
    p_push.add_argument("--seed", type=int, default=None)
    p_push.add_argument("--lora", action="append", default=[])
    p_push.add_argument("--palette", default=None)
    p_push.add_argument("--tag", action="append", default=[])
    p_push.add_argument("--force", action="store_true")
    p_push.add_argument("--dry-run", action="store_true")
    p_push.set_defaults(func=cmd_push)

    p_pull = sub.add_parser("pull-loras", help="Download LoRAs (and optional palettes) into local cache.")
    p_pull.add_argument("--project", default=DEFAULT_PROJECT)
    p_pull.add_argument("--level", default=DEFAULT_LEVEL)
    p_pull.add_argument("--model-family", default=DEFAULT_MODEL_FAMILY)
    p_pull.add_argument("--include-palettes", action="store_true", default=True)
    p_pull.add_argument("--force", action="store_true")
    p_pull.add_argument("--dry-run", action="store_true")
    p_pull.set_defaults(func=cmd_pull_loras)

    p_list = sub.add_parser("list", help="Search the central Assets catalog.json.")
    p_list.add_argument("--kind", choices=VALID_ASSET_KINDS, default=None)
    p_list.add_argument("--project", default=None)
    p_list.add_argument("--level", default=None)
    p_list.add_argument("--tag", default=None)
    p_list.add_argument("--search", default=None)
    p_list.add_argument("--refresh", action="store_true", help="Pull latest catalog.json from Drive first.")
    p_list.add_argument("--json", action="store_true")
    p_list.set_defaults(func=cmd_list)

    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        return args.func(args)
    except GDriveError as exc:
        print(f"Google Drive error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
