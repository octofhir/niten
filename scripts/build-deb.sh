#!/bin/bash
# Package a system-menu entry and the same Rust executable as the portable build.
set -euo pipefail
binary=${1:-engine/target/release/niten}
dest=${2:-.evidence/linux}
mkdir -p "$dest"
stage=$(mktemp -d "$dest/.niten-build.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
version=$("$binary" --version)
version=${version#niten }
if [[ ${NITEN_RELEASE_PACKAGE:-false} != true ]]; then
  version+="~preview.${GITHUB_RUN_NUMBER:-0}"
fi
arch=$(dpkg --print-architecture)
install -Dm755 "$binary" "$stage/usr/bin/niten"
install -Dm644 public/favicon.svg "$stage/usr/share/icons/hicolor/scalable/apps/org.octofhir.Niten.svg"
mkdir -p "$stage/DEBIAN" "$stage/usr/share/applications"
cat > "$stage/DEBIAN/control" <<END
Package: niten
Version: $version
Architecture: $arch
Maintainer: OctoFHIR <octofhir@users.noreply.github.com>
Depends: libc6 (>= 2.39), libgcc-s1, libdbus-1-3, xdg-utils, zenity
Section: science
Priority: optional
Description: Local FHIR profile editor
 Review FHIR profiles, edit rules and check examples in your browser.
 Project history stays on this computer.
END
cat > "$stage/usr/share/applications/org.octofhir.Niten.desktop" <<'END'
[Desktop Entry]
Type=Application
Name=Niten
GenericName=FHIR Profile Editor
Comment=Edit FHIR profiles and check examples locally
Keywords=FHIR;HL7;FSH;Healthcare;
Icon=org.octofhir.Niten
Exec=/usr/bin/niten --desktop
Terminal=false
Categories=Science;MedicalSoftware;
END
dpkg-deb --root-owner-group --build "$stage" "$dest/Niten-Linux-$arch.deb"
