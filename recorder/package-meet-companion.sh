#!/bin/bash
set -euo pipefail
MEET_PACKAGE_ROOT="$(cd "$(dirname "$0")" && pwd)"
MEET_PACKAGE_APP="${1:?app bundle path required}"
MEET_PACKAGE_DEST="$MEET_PACKAGE_APP/Contents/Resources/MeetCompanion"
mkdir -p "$MEET_PACKAGE_DEST"
for MEET_PACKAGE_FILE in manifest.json background.js relay.js page-observer.js content.js; do
  cp "$MEET_PACKAGE_ROOT/browser-meet/$MEET_PACKAGE_FILE" "$MEET_PACKAGE_DEST/$MEET_PACKAGE_FILE"
done
cp "$MEET_PACKAGE_ROOT/Resources/meet-native-host" "$MEET_PACKAGE_APP/Contents/Resources/meet-native-host"
chmod 755 "$MEET_PACKAGE_APP/Contents/Resources/meet-native-host"
