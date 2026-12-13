#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
results="${1:?Expected results directory}"
build="${2:?Expected derived data directory}"
mkdir -p "$results"
fixture="$PWD/.tmp/ios-test-fixtures"
fixture_pid=''
device=''
cleanup() {
  if [[ -n "$device" ]]; then xcrun simctl shutdown "$device" 2>/dev/null || true; fi
  if [[ -n "$fixture_pid" ]]; then kill "$fixture_pid" 2>/dev/null || true; fi
}
trap cleanup EXIT

run_with_timeout() {
  node -e '
    const { spawnSync } = require("node:child_process")
    const [seconds, command, ...args] = process.argv.slice(1)
    const result = spawnSync(command, args, { stdio: "inherit", timeout: Number(seconds) * 1000, killSignal: "SIGKILL" })
    if (result.error) console.error(command + ": " + result.error.message)
    process.exit(result.status ?? 1)
  ' "$@"
}

# Keep the private keys outside the result artifacts and the test application.
node scripts/ios-https-fixture.mjs "$fixture" > "$results/fixture-server.log" 2>&1 &
fixture_pid=$!
for attempt in $(seq 1 300); do
  [[ -s "$fixture/https-fixture.json" ]] && break
  kill -0 "$fixture_pid" || { cat "$results/fixture-server.log"; exit 1; }
  sleep 0.1
done
test -s "$fixture/https-fixture.json"
cp "$fixture/https-fixture.json" "$results/https-fixture.json"
xcodegen generate --spec ios/project.yml

# Compile once for the host architecture; both device families reuse the products.
run_with_timeout 600 xcodebuild build-for-testing \
  -project ios/Panda.xcodeproj -scheme Panda -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$build" \
  ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO \
  -quiet 2>&1 | tee "$results/build.log"

while IFS=$'\t' read -r runtime kind device; do
  echo "Testing $runtime on $kind ($device)"
  # Explicit readiness bounds cold boots instead of leaving xcodebuild waiting silently.
  run_with_timeout 180 xcrun simctl bootstatus "$device" -b 2>&1 | tee "$results/$runtime-$kind-boot.log"
  xcrun simctl keychain "$device" add-root-cert "$fixture/ca.pem"
  run_with_timeout 480 xcodebuild test-without-building \
    -project ios/Panda.xcodeproj -scheme Panda -configuration Debug \
    -destination "platform=iOS Simulator,id=$device" -destination-timeout 60 \
    -derivedDataPath "$build" -resultBundlePath "$results/$runtime-$kind.xcresult" \
    -parallel-testing-enabled NO -only-testing:PandaTests \
    -test-timeouts-enabled YES -default-test-execution-time-allowance 90 \
    -maximum-test-execution-time-allowance 120 -collect-test-diagnostics never \
    COMPILER_INDEX_STORE_ENABLE=NO 2>&1 | tee "$results/$runtime-$kind-tests.log"
  xcrun simctl shutdown "$device" 2>/dev/null || true
  device=''
done < "$results/targets.tsv"
