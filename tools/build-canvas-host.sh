#!/bin/bash
# Builds the CanvasHost simulator app and CanvasKit framework once per machine.
# Output lands in sidecar/canvas-host/build/dd/Build/Products/Debug-iphonesimulator,
# which the sidecar discovers in development; packaging copies the same products.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST_DIR="$ROOT/sidecar/canvas-host"
cd "$HOST_DIR"

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "xcodegen is required: brew install xcodegen" >&2
  exit 1
fi

xcodegen

DEVICE="$(xcrun simctl list devices available -j | python3 -c '
import json,sys
data=json.load(sys.stdin)
for runtime,devices in data["devices"].items():
    if "iOS" not in runtime: continue
    for d in devices:
        print(d["udid"]); sys.exit(0)
' 2>/dev/null || true)"

if [ -z "$DEVICE" ]; then
  echo "no iOS simulator available" >&2
  exit 1
fi

xcodebuild -project CanvasHostProto.xcodeproj -scheme CanvasHost \
  -destination "platform=iOS Simulator,id=$DEVICE" \
  -derivedDataPath build/dd build 2>&1 | tail -3

# The window-capture helper is pure swiftc, a few seconds.
swiftc -O "$ROOT/sidecar/canvas-capture/main.swift" \
  -o "$ROOT/sidecar/canvas-capture/build/canvas-capture" \
  -framework ScreenCaptureKit -framework CoreImage -framework AppKit 2>&1 | grep -v '^$' || true
mkdir -p "$ROOT/sidecar/canvas-capture/build"
