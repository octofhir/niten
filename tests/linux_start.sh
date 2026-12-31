#!/bin/bash
# Exercise the installed menu command inside a disposable X display.
set -euo pipefail
export HOME="$(mktemp -d)" NITEN_NO_OPEN=1 GDK_BACKEND=x11
unset PORT NITEN_DB NITEN_PACKAGE_CACHE
grep -Fx 'Exec=/usr/bin/niten --desktop' /usr/share/applications/org.octofhir.Niten.desktop
/usr/bin/niten --desktop >"$HOME/start.log" 2>&1 &
pid=$!
trap 'cat "$HOME/start.log"; kill "$pid" 2>/dev/null || true' EXIT
window=$(timeout 30 xdotool search --sync --onlyvisible --name '^Niten$' | head -1)
url=$(awk '/^Niten ready at / {print $4}' "$HOME/start.log")
[[ $url =~ ^http://127\.0\.0\.1:[0-9]+/$ ]]
curl --fail --silent "$url" -o /dev/null
xdotool windowfocus --sync "$window" key Escape
timeout 15 tail --pid="$pid" -f /dev/null
wait "$pid"
trap - EXIT
echo "Desktop window opened and quit cleanly"
