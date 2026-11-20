@echo off
setlocal
title ZCode Wallpaper Panel

rem  NODE_EXE: prefer node from PATH; edit this line if node is elsewhere.
set "NODE_EXE="
where node >nul 2>nul && set "NODE_EXE=node"
if not defined NODE_EXE set "NODE_EXE=C:\Path\To\node.exe"
if not exist "%NODE_EXE%" (
  echo  [!] node not found. Edit this .bat and point NODE_EXE at your node.exe.
  pause
  exit /b 1
)
set "HERE=%~dp0"

echo.
echo  ===== ZCode Wallpaper Panel =====
echo.
echo  Opening: http://127.0.0.1:8892/
echo  Keep this window open. Ctrl+C to stop.
echo.

start "" "http://127.0.0.1:8892/"
"%NODE_EXE%" "%HERE%panel-server.mjs"
echo.
pause
