# LobbyForge

Run and manage game servers (Minecraft Java, Bedrock, Terraria, OpenTTD, Mindustry and more) on your own hardware from one clean dashboard.

LobbyForge is a local-first app: the dashboard, API and host agent all run on your PC, and your servers stay on your machine.

## Install in one double-click

1. Open the [Releases page](https://github.com/Produde13213/LobbyForge/releases/latest).
2. Download the setup file for your system:
   - **Windows:** `LobbyForge-Setup.bat` — double-click it.
   - **Linux / macOS:** `LobbyForge-Setup.sh` — run it (or double-click it if your desktop allows running scripts).
3. Wait a couple of minutes. The setup file downloads LobbyForge, installs a private copy of Node.js if you do not have one, installs dependencies, builds the app, creates a desktop shortcut, and opens your browser at **http://127.0.0.1:8787**.
4. Create your account. The first account owns the built-in local host, so you can create and start a server right away.

After setup, use the **LobbyForge** desktop shortcut (or `start.bat` / `start.sh` in the app folder) to launch it again.

> Everything is installed under `%LOCALAPPDATA%\LobbyForge` on Windows and `~/.local/share/LobbyForge` (or `~/Library/Application Support/LobbyForge` on macOS). Your data lives in the `data` folder there and is never overwritten by updates.

## Automatic updates

LobbyForge checks GitHub for updates automatically every 30 minutes and once shortly after starting:

- If a newer **release** exists, it downloads it, keeps your data and `.env`, reinstalls, rebuilds, and restarts itself.
- If no releases exist yet, it tracks the newest commit on `main` the same way.
- Updates wait while servers are running and apply as soon as they are stopped.
- The sidebar shows an update pill when an update is available or in progress. If auto-update is off, it shows an **Install** button instead.

Manual update from a terminal:

```bash
node scripts/update.mjs --check
node scripts/update.mjs --apply --restart
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `LOBBYFORGE_UPDATE_ENABLED` | on | Set to `0` to turn off all update checks. |
| `LOBBYFORGE_AUTO_UPDATE` | on | Set to `0` to only show updates, never apply them automatically. |
| `LOBBYFORGE_UPDATE_REPO` | `Produde13213/LobbyForge` | GitHub `owner/repo` to update from. |
| `LOBBYFORGE_UPDATE_BRANCH` | `main` | Branch used when no releases exist yet. |
| `LOBBYFORGE_UPDATE_INTERVAL_MINUTES` | `30` | How often to check for updates. |
| `LOBBYFORGE_UPDATE_TOKEN` | none | Optional GitHub token to raise API rate limits. |

## Run from source (development)

Requires **Node.js 22.5 or newer**.

```bash
npm install
npm run dev      # API on :8787 + Vite dashboard on :5173
```

Production-style local run:

```bash
npm run build
npm start        # serves the dashboard and API on http://127.0.0.1:8787
```

Checks:

```bash
npm run typecheck
```

## Making a release

Releases are created automatically by GitHub Actions when you push a version tag:

```bash
npm version patch --no-git-tag-version   # or edit the version in package.json
git add -A && git commit -m "Release v1.0.1"
git tag v1.0.1
git push origin main --tags
```

The workflow in `.github/workflows/release.yml` typechecks, builds, and attaches these assets to the release:

- `LobbyForge-Setup.bat`
- `LobbyForge-Setup.sh`
- `LobbyForge-Start.bat`
- `LobbyForge-Start.sh`
- `LobbyForge-Setup.zip`

Existing installations pick up the new tag automatically through the auto-updater.

## Configuration

Copy `.env.example` to `.env` if you need to change ports, origins or data paths. All settings are optional for local use.

## Project layout

```
apps/api      Express API, WebSocket hub, catalog, Modrinth, updater
apps/agent    Host agent that installs and runs game servers
apps/web      React dashboard (Vite)
packages/shared  Shared types, schemas and constants
scripts       Update helper and end-to-end script
```

## License

MIT — see [LICENSE](LICENSE).
