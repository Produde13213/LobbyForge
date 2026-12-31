#!/usr/bin/env bash
# LobbyForge one-click installer for Linux and macOS.
# Downloads LobbyForge and a private Node.js copy when needed, installs
# dependencies, builds the app, then starts it and opens your browser.
set -euo pipefail

REPO="Produde13213/LobbyForge"
BRANCH="main"

case "$(uname -s)" in
  Darwin) LF_HOME="$HOME/Library/Application Support/LobbyForge" ;;
  *) LF_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/LobbyForge" ;;
esac
APP="$LF_HOME/app"
NODE_DIR="$LF_HOME/runtime/node"
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/lobbyforge-setup.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

echo
echo " LobbyForge - one-click installer"
echo " ================================"
echo

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const p=process.versions.node.split(".").map(Number);process.exit(p[0]>22||(p[0]===22&&p[1]>=5)?0:1)' 2>/dev/null
}

export PATH="$NODE_DIR/bin:$PATH"
if node_ok; then
  echo "[1/5] Node.js is already installed."
else
  echo "[1/5] Downloading a private copy of Node.js..."
  os="linux"
  [ "$(uname -s)" = "Darwin" ] && os="darwin"
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) arch="x64" ;;
    arm64|aarch64) arch="arm64" ;;
  esac
  sums="$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)"
  filename="$(printf '%s\n' "$sums" | grep -oE "node-v[0-9.]+-${os}-${arch}\.tar\.gz" | head -n1 || true)"
  if [ -z "$filename" ]; then
    echo "Could not find a Node.js download for ${os}-${arch}."
    exit 1
  fi
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$filename" -o "$STAGE/node.tar.gz"
  mkdir -p "$STAGE/node" "$NODE_DIR"
  tar -xzf "$STAGE/node.tar.gz" -C "$STAGE/node" --strip-components=1
  cp -R "$STAGE/node/." "$NODE_DIR/"
  export PATH="$NODE_DIR/bin:$PATH"
  hash -r 2>/dev/null || true
fi

if ! node_ok; then
  echo "Node.js 22.5 or newer could not be installed automatically."
  exit 1
fi

echo "[2/5] Downloading LobbyForge from GitHub..."
curl -fsSL "https://github.com/$REPO/archive/refs/heads/$BRANCH.tar.gz" -o "$STAGE/source.tar.gz"
mkdir -p "$STAGE/src" "$APP"
tar -xzf "$STAGE/source.tar.gz" -C "$STAGE/src"
SRC="$(find "$STAGE/src" -mindepth 1 -maxdepth 1 -type d | head -n1)"
if [ -z "$SRC" ] || [ ! -f "$SRC/package.json" ]; then
  echo "Could not find the downloaded LobbyForge source."
  exit 1
fi

# Copy the new files in, keeping user data, env files and dependencies.
(
  cd "$SRC"
  tar --exclude='./data' --exclude='./node_modules' --exclude='./.git' --exclude='./.env' --exclude='./.env.local' --exclude='./.scratch' -cf - .
) | ( cd "$APP" && tar -xf - )
chmod +x "$APP/install.sh" "$APP/start.sh" "$APP/scripts/update.mjs" 2>/dev/null || true

cd "$APP"
echo "[3/5] Installing dependencies (this can take a minute)..."
npm install --no-audit --no-fund
echo "[4/5] Building LobbyForge..."
npm run build

echo "[5/5] Creating a launcher..."
if [ "$(uname -s)" = "Darwin" ]; then
  if [ -d "$HOME/Desktop" ]; then
    ln -sf "$APP/start.sh" "$HOME/Desktop/LobbyForge.command" 2>/dev/null || true
  fi
else
  mkdir -p "$HOME/.local/bin"
  ln -sf "$APP/start.sh" "$HOME/.local/bin/lobbyforge" 2>/dev/null || true
  if [ -d "$HOME/Desktop" ]; then
    ln -sf "$APP/start.sh" "$HOME/Desktop/LobbyForge.sh" 2>/dev/null || true
  fi
fi

echo
echo "LobbyForge is ready!"
if [ "${1:-}" != "--no-start" ]; then
  echo "Starting it now - your browser will open at http://127.0.0.1:8787"
  exec "$APP/start.sh"
fi
