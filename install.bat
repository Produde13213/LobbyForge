@echo off
setlocal EnableExtensions EnableDelayedExpansion
title LobbyForge Setup

set "REPO=Produde13213/LobbyForge"
set "LF_HOME=%LOCALAPPDATA%\LobbyForge"
set "APP=%LF_HOME%\app"
set "NODE_DIR=%LF_HOME%\runtime\node"
set "STAGE=%TEMP%\lobbyforge-setup-%RANDOM%%RANDOM%"

echo.
echo  LobbyForge - one-click installer
echo  ================================
echo.

rem --- 1. Make sure a recent Node.js is available -----------------------------
set "PATH=%NODE_DIR%;%PATH%"
set "NEED_NODE=1"
where node >nul 2>nul
if errorlevel 1 goto :node_check_done
node -e "const p=process.versions.node.split('.').map(Number);process.exit(p[0]>22||(p[0]===22&&p[1]>=5)?0:1)" >nul 2>nul
if errorlevel 1 goto :node_check_done
set "NEED_NODE=0"
:node_check_done

if "%NEED_NODE%"=="0" (
  echo [1/5] Node.js is already installed.
  goto :got_node
)

echo [1/5] Downloading a private copy of Node.js...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $arch=if($env:PROCESSOR_ARCHITECTURE -match 'ARM'){'arm64'}else{'x64'}; $idx=Invoke-RestMethod 'https://nodejs.org/dist/index.json'; $rel=$idx | Where-Object { $_.lts -and ([version]($_.version.TrimStart('v')) -ge [version]'22.5.0') } | Select-Object -First 1; if(-not $rel){ throw 'Could not find a Node.js release online.' }; $ver=$rel.version; $file='node-'+$ver+'-win-'+$arch+'.zip'; New-Item -ItemType Directory -Force -Path '%STAGE%' | Out-Null; Invoke-WebRequest ('https://nodejs.org/dist/'+$ver+'/'+$file) -OutFile ('%STAGE%\'+$file); Expand-Archive -Path ('%STAGE%\'+$file) -DestinationPath '%STAGE%\node' -Force; New-Item -ItemType Directory -Force -Path '%NODE_DIR%' | Out-Null; Copy-Item -Path ('%STAGE%\node\node-'+$ver+'-win-'+$arch+'\*') -Destination '%NODE_DIR%' -Recurse -Force"
if errorlevel 1 goto :fail
set "PATH=%NODE_DIR%;%PATH%"

:got_node
where node >nul 2>nul
if errorlevel 1 goto :fail

rem --- 2. Download the newest LobbyForge source -------------------------------
echo [2/5] Downloading LobbyForge from GitHub...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; New-Item -ItemType Directory -Force -Path '%STAGE%' | Out-Null; Invoke-WebRequest 'https://github.com/%REPO%/archive/refs/heads/main.zip' -OutFile ('%STAGE%\source.zip'); Expand-Archive -Path ('%STAGE%\source.zip') -DestinationPath ('%STAGE%\src') -Force"
if errorlevel 1 goto :fail

set "SRC=%STAGE%\src\LobbyForge-main"
if not exist "%SRC%\package.json" (
  for /d %%D in ("%STAGE%\src\*") do if exist "%%D\package.json" set "SRC=%%D"
)
if not exist "%SRC%\package.json" (
  echo Could not find the downloaded LobbyForge source.
  goto :fail
)

if not exist "%APP%" mkdir "%APP%"
robocopy "%SRC%" "%APP%" /E /XD data node_modules .git .runtime .scratch .github /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 goto :fail

rem --- 3. Install dependencies and build --------------------------------------
cd /d "%APP%"
echo [3/5] Installing dependencies (this can take a minute)...
call npm install --no-audit --no-fund
if errorlevel 1 goto :fail

echo [4/5] Building LobbyForge...
call npm run build
if errorlevel 1 goto :fail

rem --- 5. Create a desktop shortcut and start ---------------------------------
echo [5/5] Creating a desktop shortcut...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws=New-Object -ComObject WScript.Shell; $s=$ws.CreateShortcut([Environment]::GetFolderPath('Desktop')+'\LobbyForge.lnk'); $s.TargetPath='%APP%\start.bat'; $s.WorkingDirectory='%APP%'; $s.IconLocation='%SystemRoot%\System32\shell32.dll,17'; $s.Description='Start LobbyForge'; $s.Save()" >nul 2>nul

rmdir /s /q "%STAGE%" >nul 2>nul

echo.
echo LobbyForge is ready! Starting it now...
echo Your browser will open at http://127.0.0.1:8787
echo (Look for the LobbyForge shortcut on your desktop next time.)
echo.
start "" "%APP%\start.bat"
exit /b 0

:fail
echo.
echo Setup did not finish. Check your internet connection and try again.
echo If the problem continues, run this file from a Command Prompt to see the full error.
pause
exit /b 1
