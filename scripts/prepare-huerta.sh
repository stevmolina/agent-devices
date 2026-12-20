#!/bin/bash
# Export the synthetic app once, separately from the QA runner. No native build.
set -euo pipefail
umask 077
snapshot=27ae31d8fde314a7fb3ab9263129c366edd19dc8
mkdir -p artifacts
mkdir artifacts/huerta
git fetch --no-tags https://github.com/stevmolina/agent-devices.git "$snapshot"
git archive "$snapshot" | tar -x -C artifacts/huerta
cd artifacts/huerta
export CI=1 EXPO_NO_TELEMETRY=1 EXPO_OFFLINE=1 EXPO_PUBLIC_API_URL=/api
pnpm install --ignore-workspace --frozen-lockfile --ignore-scripts
node_modules/.bin/expo export -p web --max-workers 2
