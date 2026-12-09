#!/usr/bin/env bash
set -euo pipefail

# Installs or symlinks director-console/plugin into ~/.gemini/config/plugins/indie-game-studio
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_PLUGIN="${REPO_ROOT}/plugin"
TARGET_DIR="${HOME}/.gemini/config/plugins/indie-game-studio"

MODE="symlink"
if [[ "${1:-}" == "--copy" ]]; then
  MODE="copy"
fi

mkdir -p "$(dirname "${TARGET_DIR}")"

if [[ "${MODE}" == "symlink" ]]; then
  if [[ -d "${TARGET_DIR}" && ! -L "${TARGET_DIR}" ]]; then
    BACKUP="${TARGET_DIR}.backup.$(date +%Y%m%d_%H%M%S)"
    echo "Backing up existing directory ${TARGET_DIR} -> ${BACKUP}"
    mv "${TARGET_DIR}" "${BACKUP}"
  fi
  rm -f "${TARGET_DIR}"
  ln -s "${SRC_PLUGIN}" "${TARGET_DIR}"
  echo "Symlinked ${TARGET_DIR} -> ${SRC_PLUGIN}"
else
  rm -rf "${TARGET_DIR}"
  cp -R "${SRC_PLUGIN}" "${TARGET_DIR}"
  echo "Copied ${SRC_PLUGIN} -> ${TARGET_DIR}"
fi
