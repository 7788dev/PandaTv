#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
results="${1:?Expected results directory}"
build="${2:?Expected derived data directory}"
mode="${3:-simulator}"
[[ "$mode" == simulator || "$mode" == unit ]] || { echo "Unknown test mode: $mode" >&2; exit 1; }
mkdir -p "$results"
fixture="$PWD/.tmp/ios-test-fixtures"
fixture_pid=''
device=''

run_with_timeout() {
  node scripts/ios-run-command.mjs "$@"
}

cleanup() {
  if [[ -n "$device" ]]; then run_with_timeout 30 xcrun simctl shutdown "$device" || true; fi
  if [[ -n "$fixture_pid" ]]; then kill "$fixture_pid" 2>/dev/null || true; fi
}
trap cleanup EXIT

# Remux the existing silent fixture without changing its frames or timestamps.
if [[ "$mode" == simulator ]]; then
  mkdir -p "$fixture"
  if command -v ffmpeg >/dev/null; then
    ffmpeg=ffmpeg
  else
    tools="$fixture/fixture-tools"
    python3 -m venv "$tools"
    "$tools/bin/pip" --disable-pip-version-check -q install imageio-ffmpeg==0.6.0
    ffmpeg=$("$tools/bin/python" -c 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())')
  fi
  "$ffmpeg" -hide_banner -loglevel error -y -i e2e/fixtures/alignment.mp4 -an -c:v copy \
    -hls_time 6 -hls_playlist_type vod -hls_segment_filename "$fixture/part-%02d.ts" "$fixture/official.m3u8"
fi

# Keep the private keys outside the result artifacts and the test application.
rm -f "$fixture/https-fixture.json"
node scripts/ios-https-fixture.mjs "$fixture" > "$results/fixture-server.log" 2>&1 &
fixture_pid=$!
for attempt in $(seq 1 300); do
  [[ -s "$fixture/https-fixture.json" ]] && break
  kill -0 "$fixture_pid" || { cat "$results/fixture-server.log"; exit 1; }
  sleep 0.1
done
test -s "$fixture/https-fixture.json"
cp "$fixture/https-fixture.json" "$results/https-fixture.json"
if [[ "$mode" == unit ]]; then
  # Only the public anchor belongs in the macOS XCTest bundle.
  openssl x509 -in "$fixture/ca.pem" -outform DER -out "$fixture/https-fixture-ca.der"
fi
run_with_timeout 30 xcodegen generate --spec ios/project.yml

if [[ "$mode" == unit ]]; then
  echo 'Building PandaCoreTests'
  run_with_timeout 180 xcodebuild build-for-testing \
    -project ios/Panda.xcodeproj -scheme PandaCoreTests -configuration Debug \
    -destination 'platform=macOS' -derivedDataPath "$build" \
    CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO COMPILER_INDEX_STORE_ENABLE=NO \
    -quiet 2>&1 | tee "$results/core-build.log"
  echo 'Running PandaCoreTests'
  run_with_timeout 180 xcodebuild test-without-building \
    -project ios/Panda.xcodeproj -scheme PandaCoreTests -configuration Debug \
    -destination 'platform=macOS' -derivedDataPath "$build" \
    -resultBundlePath "$results/core-tests.xcresult" -parallel-testing-enabled NO \
    -test-timeouts-enabled YES -default-test-execution-time-allowance 60 \
    -maximum-test-execution-time-allowance 90 -collect-test-diagnostics never \
    CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO COMPILER_INDEX_STORE_ENABLE=NO \
    2>&1 | tee "$results/core-tests.log"
  exit 0
fi

# Compile once per runner and reuse the products across its selected runtimes.
run_with_timeout 600 xcodebuild build-for-testing \
  -project ios/Panda.xcodeproj -scheme Panda -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$build" \
  ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO \
  -quiet 2>&1 | tee "$results/build.log"

while IFS=$'\t' read -r runtime kind device; do
  echo "Testing $runtime on $kind ($device)"
  # Explicit readiness bounds cold boots instead of leaving xcodebuild waiting silently.
  run_with_timeout 180 xcrun simctl bootstatus "$device" -b 2>&1 | tee "$results/$runtime-$kind-boot.log"
  # On a cold simulator the system UI can be ready before the keychain service.
  echo "Installing the HTTPS test root on $runtime ($kind)"
  run_with_timeout 120 xcrun simctl keychain "$device" add-root-cert "$fixture/ca.pem" 2>&1 | tee "$results/$runtime-$kind-keychain.log"
  run_with_timeout 480 xcodebuild test-without-building \
    -project ios/Panda.xcodeproj -scheme Panda -configuration Debug \
    -destination "platform=iOS Simulator,id=$device" -destination-timeout 60 \
    -derivedDataPath "$build" -resultBundlePath "$results/$runtime-$kind.xcresult" \
    -parallel-testing-enabled NO -only-testing:PandaTests \
    -test-timeouts-enabled YES -default-test-execution-time-allowance 90 \
    -maximum-test-execution-time-allowance 120 -collect-test-diagnostics never \
    COMPILER_INDEX_STORE_ENABLE=NO 2>&1 | tee "$results/$runtime-$kind-tests.log"
  run_with_timeout 30 xcrun simctl shutdown "$device" || true
  device=''
done < "$results/targets.tsv"
