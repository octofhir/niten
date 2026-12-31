#!/bin/sh
# Finder does not reliably inherit the PATH from an interactive terminal.
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:${CARGO_HOME:-$HOME/.cargo}/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
if ! node -e 'process.exit(parseInt(process.versions.node) >= 24 ? 0 : 1)' 2>/dev/null; then
  for bin in /opt/homebrew/opt/node@24/bin /usr/local/opt/node@24/bin \
      "${NVM_DIR:-$HOME/.nvm}"/versions/node/v24.*/bin \
      "${FNM_DIR:-$HOME/Library/Application Support/fnm}"/node-versions/v24.*/installation/bin \
      "$HOME"/.local/share/fnm/node-versions/v24.*/installation/bin; do
    if [ -x "$bin/node" ]; then
      export PATH="$bin:$PATH"
      break
    fi
  done
fi
if ! command -v node >/dev/null; then
  echo "Node.js 24 is required. Install it from https://nodejs.org/ and try again." >&2
  exit 1
fi
exec node scripts/start.mjs
