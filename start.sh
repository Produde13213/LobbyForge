#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if [ ! -f package.json ]; then
  for candidate in "$HOME/.local/share/LobbyForge/app" "$HOME/Library/Application Support/LobbyForge/app"; do
    if [ -f "$candidate/package.json" ]; then
      exec "$candidate/start.sh" "$@"
    fi
  done
  echo "Run the LobbyForge Setup script first."
  exit 1
fi

for node_dir in "$PWD/.runtime/node" "$HOME/.local/share/LobbyForge/runtime/node" "$HOME/Library/Application Support/LobbyForge/runtime/node"; do
  if [ -x "$node_dir/bin/node" ]; then
    export PATH="$node_dir/bin:$PATH"
    break
  fi
done

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js was not found. Run the LobbyForge Setup script again."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "Installing dependencies..."
  npm install --no-audit --no-fund
fi

if [ ! -f apps/api/dist/index.js ]; then
  echo "Building LobbyForge..."
  npm run build
fi

export LOBBYFORGE_OPEN_BROWSER=1
echo
echo "Starting LobbyForge at http://127.0.0.1:8787"
echo "Keep this terminal open while you use LobbyForge. Press Ctrl+C to stop."
echo
exec node apps/api/dist/index.js
