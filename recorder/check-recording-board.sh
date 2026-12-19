#!/bin/bash
# Isolated UI fixture. No installation, recording, credentials or network.
set -euo pipefail
cd "$(dirname "$0")"
binary="${RECORDER_TEST_BINARY:-.build/release/SwarmRecorder}"
test -f "$binary"
preview_dir="$(mktemp -d "${TMPDIR:-/tmp}/bumblebee-notebook.XXXXXX")"
trap 'rm -rf "$preview_dir"' EXIT
app="$preview_dir/NotebookPreview.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$binary" "$app/Contents/MacOS/SwarmRecorder"
cp Resources/BeeMark.png "$app/Contents/Resources/BeeMark.png"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>io.dodobrands.bumblebee.notebook-preview</string>
<key>CFBundleName</key><string>NotebookPreview</string>
<key>CFBundleExecutable</key><string>SwarmRecorder</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$app"
"$app/Contents/MacOS/SwarmRecorder" --selftest-recording-board "$@"
