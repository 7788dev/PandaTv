#!/usr/bin/env bash
set -euo pipefail

: "${SOURCE_RUN_ID:?Provide a successful source CI run ID}"
: "${ARTIFACT_NAME:?Provide the desktop distribution artifact name}"
root="$RUNNER_TEMP/panda-artifact"
evidence="$GITHUB_WORKSPACE/.tmp/artifact-evidence"
mkdir -p "$root/download" "$evidence"
gh run view "$SOURCE_RUN_ID" --json headSha,conclusion,status,url > "$evidence/source-run.json"
node - "$evidence/source-run.json" <<'JS'
const fs = require('node:fs')
const run = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
if (run.status !== 'completed' || run.conclusion !== 'success') throw new Error('Source CI did not complete successfully')
console.log(`Testing compiled artifacts from ${run.headSha}: ${run.url}`)
JS
gh run download "$SOURCE_RUN_ID" --name "$ARTIFACT_NAME" --dir "$root/download"

if [[ "$RUNNER_OS" == Linux ]]; then
  deb=$(find "$root/download" -type f -name '*.deb' -print -quit)
  image=$(find "$root/download" -type f -name '*.AppImage' -print -quit)
  test -n "$deb" && test -n "$image"
  sha256sum "$deb" "$image" > "$evidence/package-sha256.txt"
  dpkg-deb --info "$deb" > "$evidence/deb-info.txt"
  sudo apt-get install --no-install-recommends -y "$deb" 2>&1 | tee "$evidence/deb-install.txt"
  package=$(dpkg-deb -f "$deb" Package)
  dpkg -L "$package" > "$evidence/deb-files.txt"
  executable=''
  while IFS= read -r candidate; do
    if [[ -f "$candidate" && -x "$candidate" ]] && { [[ "$(basename "$candidate")" == "$package" ]] || [[ "$(basename "$candidate")" =~ ^[pP]anda$ ]]; }; then
      executable="$candidate"
      break
    fi
  done < "$evidence/deb-files.txt"
  test -n "$executable"
  asar="$(dirname "$executable")/resources/app.asar"
  chmod +x "$image"
  mkdir -p "$root/appimage"
  (cd "$root/appimage" && "$image" --appimage-extract > "$evidence/appimage-extraction.txt")
  appimage_executable=$(find "$root/appimage/squashfs-root" -maxdepth 1 -type f -name "$(basename "$executable")" -print -quit)
  test -x "$appimage_executable"
  echo "PANDA_APPIMAGE_EXECUTABLE=$appimage_executable" >> "$GITHUB_ENV"
  echo "PANDA_APPIMAGE_PATH=$image" >> "$GITHUB_ENV"
elif [[ "$RUNNER_OS" == macOS ]]; then
  test "$(uname -m)" = arm64
  dmg=$(find "$root/download" -type f -name '*-mac-arm64.dmg' -print -quit)
  test -n "$dmg"
  shasum -a 256 "$dmg" > "$evidence/package-sha256.txt"
  mount="$root/mount"
  mkdir -p "$mount" "$root/installed"
  hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$mount"
  trap 'hdiutil detach "$mount" || true' EXIT
  test -d "$mount/Panda.app"
  ditto "$mount/Panda.app" "$root/installed/Panda.app"
  hdiutil detach "$mount"
  trap - EXIT
  app="$root/installed/Panda.app"
  xattr -cr "$app"
  codesign --verify --deep --strict --verbose=2 "$app" 2>&1 | tee "$evidence/codesign-verify.txt"
  codesign --display --verbose=2 "$app" 2>&1 | tee "$evidence/codesign-details.txt"
  grep -q 'Signature=adhoc' "$evidence/codesign-details.txt"
  executable="$app/Contents/MacOS/Panda"
  asar="$app/Contents/Resources/app.asar"
else
  echo "Unsupported runner: $RUNNER_OS" >&2
  exit 1
fi

test -x "$executable" && test -f "$asar"
echo "PANDA_E2E_EXECUTABLE=$executable" >> "$GITHUB_ENV"
echo "PANDA_ARTIFACT_ASAR=$asar" >> "$GITHUB_ENV"
printf 'Executable: %s\nASAR: %s\n' "$executable" "$asar" | tee "$evidence/installed-paths.txt"
