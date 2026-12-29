#!/usr/bin/env bash
# Build a clean source archive of the PocketAdvance project (no ROMs, secrets, logs, caches or node_modules).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${1:-$ROOT/dist}"
mkdir -p "$OUT_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="$OUT_DIR/pocketadvance-src-$STAMP.tar.gz"

tar -czf "$ARCHIVE" -C "$ROOT" \
  --exclude='./.git' \
  --exclude='./node_modules' \
  --exclude='./server/data' \
  --exclude='./dist' \
  --exclude='./colab/output' \
  --exclude='./colab/work' \
  --exclude='./.gradle' \
  --exclude='./android/.gradle' \
  --exclude='./android/app/build' \
  --exclude='./android/build' \
  --exclude='./android/local.properties' \
  --exclude='*.log' \
  --exclude='__pycache__' \
  --exclude='*.pyc' \
  --exclude='.ipynb_checkpoints' \
  --exclude='*.gba' \
  --exclude='*.apk' \
  --exclude='*.aab' \
  --exclude='*.keystore' \
  --exclude='*.jks' \
  .

echo "$ARCHIVE"
