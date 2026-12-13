#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export CI=1 EXPO_NO_TELEMETRY=1
if [ ! -f android/gradlew ]; then pnpm exec expo prebuild --platform android --no-install; fi
cd android
./gradlew :app:assembleDebug --no-daemon --max-workers=3 -PreactNativeArchitectures=arm64-v8a -PreactNativeDevServerPort=8081
