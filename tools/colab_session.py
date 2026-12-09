#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Safe, credit-conscious wrapper around `google-colab-cli` (`colab`)."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from types import TracebackType

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from pipeline_config import COLAB_HF_CACHE_DIR, DRIVE_MOUNT_ROOT  # noqa: E402


class ColabCLIError(RuntimeError):
    pass


def find_colab_executable() -> str:
    exe = shutil.which("colab")
    if exe:
        return exe
    fallback = Path.home() / ".local" / "bin" / "colab"
    if fallback.is_file():
        return str(fallback)
    raise ColabCLIError(
        "Could not find `colab` CLI. Install it with: "
        "uv tool install git+https://github.com/googlecolab/google-colab-cli"
    )


def discover_hf_token() -> str | None:
    """Read HF_TOKEN from env or standard Hugging Face CLI token cache (never committed)."""
    for var in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HUGGINGFACE_HUB_TOKEN"):
        val = os.environ.get(var, "").strip()
        if val:
            return val
    token_file = Path.home() / ".cache" / "huggingface" / "token"
    if token_file.is_file():
        val = token_file.read_text(encoding="utf-8").strip()
        if val:
            return val
    return None


class ColabSession:
    """Context manager for provisioning, mounting Drive, running jobs, and tearing down Colab VMs."""

    def __init__(
        self,
        name: str,
        *,
        gpu: str | None = "L4",
        high_mem: bool = False,
        mount_drive: bool = True,
        keep: bool = False,
        reuse_existing: bool = False,
    ) -> None:
        self.name = name
        self.gpu = gpu
        self.high_mem = high_mem
        self.mount_drive = mount_drive
        self.keep = keep
        self.reuse_existing = reuse_existing
        self.colab_bin = find_colab_executable()
        self.started = False

    @staticmethod
    def _redact_cmd(cmd: list[str]) -> str:
        redacted: list[str] = []
        for idx, tok in enumerate(cmd):
            if idx > 0 and cmd[idx - 1] == "--env" and "=" in tok:
                key, _ = tok.split("=", 1)
                if any(s in key.upper() for s in ("TOKEN", "SECRET", "KEY", "PASS")):
                    redacted.append(f"{key}=<REDACTED>")
                    continue
            redacted.append(tok)
        return " ".join(redacted)

    def _run(
        self,
        args: list[str],
        *,
        capture: bool = False,
        check: bool = True,
        input_text: str | None = None,
    ) -> subprocess.CompletedProcess[str]:
        cmd = [self.colab_bin, *args]
        proc = subprocess.run(
            cmd,
            input=input_text,
            text=True,
            capture_output=capture,
        )
        if check and proc.returncode != 0:
            detail = ""
            if capture:
                detail = f": {(proc.stderr or proc.stdout).strip()}"
            raise ColabCLIError(f"`{self._redact_cmd(cmd)}` failed (exit {proc.returncode}){detail}")
        return proc

    def build_new_command(self) -> list[str]:
        cmd = [self.colab_bin, "new", "-s", self.name]
        if self.gpu:
            cmd.extend(["--gpu", self.gpu])
        if self.high_mem:
            cmd.append("--high-mem")
        return cmd

    def start(self) -> None:
        if not self.reuse_existing:
            args = ["new", "-s", self.name]
            if self.gpu:
                args.extend(["--gpu", self.gpu])
            if self.high_mem:
                args.append("--high-mem")
            print(f"[colab] Provisioning session '{self.name}' (gpu={self.gpu or 'CPU'})...")
            self._run(args)
            time.sleep(2.0)
        self.started = True

        if self.mount_drive and not self.reuse_existing:
            print(f"[colab] Mounting Google Drive in '{self.name}' at /content/drive...")
            self._run(["drivemount", "-s", self.name, "/content/drive"])

    def upload(self, local_path: Path, remote_path: str) -> None:
        print(f"[colab] Uploading {local_path} -> {remote_path}")
        self._run(["upload", "-s", self.name, str(local_path), remote_path])

    def download(self, remote_path: str, local_path: Path) -> None:
        local_path.parent.mkdir(parents=True, exist_ok=True)
        print(f"[colab] Downloading {remote_path} -> {local_path}")
        self._run(["download", "-s", self.name, remote_path, str(local_path)])

    def install(self, packages: list[str]) -> None:
        if not packages:
            return
        print(f"[colab] Installing packages: {', '.join(packages)}")
        self._run(["install", "-s", self.name, *packages])

    def build_exec_command(
        self,
        script_path: Path,
        *,
        timeout: float = 0.0,
        env: dict[str, str] | None = None,
    ) -> list[str]:
        cmd = [self.colab_bin, "exec", "-s", self.name, "-f", str(script_path), "--timeout", str(timeout)]
        merged_env = {"HF_HOME": COLAB_HF_CACHE_DIR, "PYTHONUNBUFFERED": "1"}
        if env:
            merged_env.update(env)
        for k, v in merged_env.items():
            cmd.extend(["--env", f"{k}={v}"])
        return cmd

    def exec_file(
        self,
        script_path: Path,
        *,
        timeout: float = 0.0,
        env: dict[str, str] | None = None,
        include_hf_token: bool = True,
    ) -> None:
        merged_env = dict(env or {})
        if include_hf_token and "HF_TOKEN" not in merged_env:
            token = discover_hf_token()
            if token:
                merged_env["HF_TOKEN"] = token
        args = ["exec", "-s", self.name, "-f", str(script_path), "--timeout", str(timeout)]
        full_env = {"HF_HOME": COLAB_HF_CACHE_DIR, "PYTHONUNBUFFERED": "1", **merged_env}
        for k, v in full_env.items():
            args.extend(["--env", f"{k}={v}"])
        print(f"[colab] Executing {script_path.name} in session '{self.name}'...")
        self._run(args)

    def exec_code(
        self,
        code: str,
        *,
        timeout: float = 120.0,
        env: dict[str, str] | None = None,
    ) -> str:
        args = ["exec", "-s", self.name, "--timeout", str(timeout)]
        full_env = {"HF_HOME": COLAB_HF_CACHE_DIR, "PYTHONUNBUFFERED": "1", **(env or {})}
        for k, v in full_env.items():
            args.extend(["--env", f"{k}={v}"])
        proc = self._run(args, input_text=code, capture=True)
        return proc.stdout

    def stop(self) -> None:
        if not self.started:
            return
        print(f"[colab] Stopping session '{self.name}' to preserve compute units...")
        try:
            self._run(["stop", "-s", self.name], check=False)
        finally:
            self.started = False

    def __enter__(self) -> "ColabSession":
        self.start()
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        if self.keep:
            print(f"[colab] Keeping session '{self.name}' alive (--keep). Stop it later with: colab stop -s {self.name}")
        else:
            self.stop()


def main() -> int:
    parser = argparse.ArgumentParser(description="Inspect and manage Google Colab CLI sessions.")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("usage", help="Show Colab compute-unit balance and burn rate.")
    sub.add_parser("sessions", help="List active Colab sessions.")
    sub.add_parser("stop-all", help="Stop all active Colab sessions.")

    p_smoke = sub.add_parser("smoke-mount", help="Spin up a session, verify Drive Assets mount, and tear down.")
    p_smoke.add_argument("--session", default="asset-smoke")
    p_smoke.add_argument("--gpu", default="T4", choices=("T4", "L4", "A100", "H100", "CPU"))
    p_smoke.add_argument("--keep", action="store_true")

    args = parser.parse_args()
    colab_bin = find_colab_executable()

    if args.command == "usage":
        return subprocess.run([colab_bin, "usage"]).returncode
    if args.command == "sessions":
        return subprocess.run([colab_bin, "sessions"]).returncode
    if args.command == "stop-all":
        return subprocess.run([colab_bin, "stop", "--all"]).returncode
    if args.command == "smoke-mount":
        gpu = None if args.gpu == "CPU" else args.gpu
        with ColabSession(args.session, gpu=gpu, mount_drive=True, keep=args.keep) as sess:
            out = sess.exec_code(
                f"import os, torch\n"
                f"print('CUDA:', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU')\n"
                f"root = {DRIVE_MOUNT_ROOT!r}\n"
                f"print('Assets exists:', os.path.isdir(root))\n"
                f"print('Contents:', sorted(os.listdir(root)) if os.path.isdir(root) else [])\n"
            )
            print(out.strip())
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
