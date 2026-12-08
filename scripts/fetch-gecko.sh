#!/usr/bin/env bash
set -e

REPO="newtjs/Newt-Runtime"
TAG="v161.0.1-gecko"
ASSET="newt-runtime-linux-x64.tar.gz"
FALLBACK_ASSET="newt-gecko-linux-x64.tar.gz"
DEST_DIR="vendor/newt-runtime"

if [ -d "$DEST_DIR/bin" ] && [ -x "$DEST_DIR/bin/firefox" ]; then
  echo "Newt runtime already exists in $DEST_DIR"
  exit 0
fi

echo "Fetching Newt runtime release from $REPO..."
mkdir -p "$DEST_DIR"

BASE="https://github.com/$REPO/releases/download/$TAG"
DOWNLOAD_URL=$(curl -fsSL "$BASE/$ASSET" -o /dev/null -w '%{url_effective}' 2>/dev/null || true)

if [ -z "$DOWNLOAD_URL" ]; then
  DOWNLOAD_URL=$(curl -fsSL "$BASE/$FALLBACK_ASSET" -o /dev/null -w '%{url_effective}' 2>/dev/null || true)
fi

if [ -z "$DOWNLOAD_URL" ]; then
  echo "Error: Could not find release asset in $REPO"
  exit 1
fi

echo "Downloading $DOWNLOAD_URL..."
curl -fsSL "$DOWNLOAD_URL" -o /tmp/newt-runtime.tar.gz

echo "Extracting to $DEST_DIR..."
tar -xzf /tmp/newt-runtime.tar.gz --strip-components=1 -C "$DEST_DIR"
rm -f /tmp/newt-runtime.tar.gz

echo "Newt runtime ready at $DEST_DIR!"
