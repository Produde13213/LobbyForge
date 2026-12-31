@echo off
setlocal EnableExtensions
title LobbyForge
cd /d "%~dp0"

if not exist "package.json" (
  if exist "%LOCALAPPDATA%\LobbyForge\app\start.bat" (
    call "%LOCALAPPDATA%\LobbyForge\app\start.bat"
    exit /b %errorlevel%
  )
  echo Run the LobbyForge Setup script first.
  pause
  exit /b 1
)

if exist "%~dp0.runtime\node\node.exe" set "PATH=%~dp0.runtime\node;%PATH%"
if exist "%LOCALAPPDATA%\LobbyForge\runtime\node\node.exe" set "PATH=%LOCALAPPDATA%\LobbyForge\runtime\node;%PATH%"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Run the LobbyForge Setup script again.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Installing dependencies...
  call npm install --no-audit --no-fund
  if errorlevel 1 goto :fail
)

if not exist "apps\api\dist\index.js" (
  echo Building LobbyForge...
  call npm run build
  if errorlevel 1 goto :fail
)

echo.
echo Starting LobbyForge at http://127.0.0.1:8787
echo Keep this window open while you use LobbyForge. Close it to stop.
echo.
set "LOBBYFORGE_OPEN_BROWSER=1"
node apps/api/dist/index.js
echo.
echo LobbyForge stopped.
pause
exit /b 0

:fail
echo.
echo Something went wrong. Run the LobbyForge Setup script again.
pause
exit /b 1
