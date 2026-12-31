#!/bin/bash
# Package the already built native executable. The app contains no toolchain.
set -euo pipefail
binary=${1:-engine/target/release/niten}
dest=${2:-.evidence/mac}
test -x "$binary" || { echo "Build niten first." >&2; exit 1; }
mkdir -p "$dest"
if [[ -e "$dest/Niten.app" || -L "$dest/Niten.app" ]]; then
  echo "An app already exists in $dest. Choose an empty destination." >&2
  exit 1
fi
links=$(otool -L "$binary" | tail -n +2)
if grep -Ev '^[[:space:]]+/(System/Library|usr/lib)/' <<< "$links"; then
  echo "The executable depends on external libraries." >&2
  exit 1
fi
stage=$(mktemp -d "$dest/.niten-build.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/Niten.app"
contents="$app/Contents"
icons="$stage/Niten.iconset"
mkdir -p "$contents"/{Resources,MacOS,Helpers} "$icons"
cp "$binary" "$contents/Helpers/niten"
version=$("$binary" --version)
plutil -convert xml1 -o "$contents/Info.plist" - <<PLIST
{
  "CFBundleIdentifier": "org.octofhir.niten",
  "CFBundleDisplayName": "Niten",
  "CFBundleName": "Niten",
  "CFBundleExecutable": "Niten",
  "CFBundleIconFile": "Niten.icns",
  "CFBundlePackageType": "APPL",
  "CFBundleVersion": "1",
  "CFBundleShortVersionString": "${version#niten }",
  "LSMinimumSystemVersion": "11.0",
  "NSHighResolutionCapable": true
}
PLIST
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    suffix=""
    if [[ $scale == 2 ]]; then suffix="@2x"; fi
    px=$((size * scale))
    sips -z "$px" "$px" public/apple-touch-icon.png --out "$icons/icon_${size}x${size}$suffix.png" >/dev/null
  done
done
iconutil -c icns "$icons" -o "$contents/Resources/Niten.icns"
# Match the Apple silicon deployment target of the Rust executable. Swift
# otherwise defaults to the build host's OS, blocking older Macs at launch.
swiftc -target "$(uname -m)-apple-macosx11.0" -O scripts/mac/Niten.swift -o "$contents/MacOS/Niten"
minos=$(otool -l "$contents/MacOS/Niten" | awk '$1 == "minos" {print $2}')
test "$minos" = "11.0" || { echo "Unexpected launcher target: $minos" >&2; exit 1; }
codesign --force --sign - --timestamp=none "$contents/Helpers/niten"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
mv "$app" "$dest/Niten.app"
echo "$dest/Niten.app"
