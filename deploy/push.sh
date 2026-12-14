#!/usr/bin/env bash
# Run on the Mac: copies the repo (including the untracked startup/ photos) to the Pi over SSH.
# rsync instead of git clone, so the gift Pi never holds your GitHub credentials.
set -euo pipefail

PI="${1:-pi@darkroom.local}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"

rsync -av --delete \
  --exclude ".git/" --exclude ".venv/" --exclude "var/" --exclude "vendor/" \
  --exclude "__pycache__/" --exclude ".DS_Store" \
  "$REPO_DIR/" "$PI:~/darkroom/"
