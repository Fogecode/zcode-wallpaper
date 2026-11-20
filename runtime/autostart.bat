@echo off
setlocal
title ZCode Wallpaper (autostart)

rem ============================================================
rem  Non-interactive launcher for the Startup folder.
rem  - debug port already open  -> inject only
rem  - ZCode running w/o port   -> restart it silently
rem  - ZCode not running        -> start it with the port
rem  No pause, no prompts: safe to run minimized at logon.
rem ============================================================

rem  ZCODE_EXE: point this at your ZCode install (ZCode.exe).
set "ZCODE_EXE=C:\Path\To\ZCode\ZCode.exe"
if not exist "%ZCODE_EXE%" (
  echo  [!] ZCode.exe not found. Edit this .bat and set ZCODE_EXE.
  pause
  exit /b 1
)
set "PORT=9222"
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

curl -s -m 1 -o NUL "http://127.0.0.1:%PORT%/json/list" >nul 2>&1
if not errorlevel 1 goto INJECT

tasklist /FI "IMAGENAME eq ZCode.exe" /NH 2>nul | find /I "ZCode.exe" >nul
if not errorlevel 1 (
  taskkill /F /IM ZCode.exe >nul 2>&1
  timeout /t 2 /nobreak >nul
)

if not exist "%ZCODE_EXE%" exit /b 1
start "" "%ZCODE_EXE%" --remote-debugging-port=%PORT%

set /a T=0
:WAIT
set /a T+=1
if %T% GTR 90 exit /b 1
curl -s -m 1 -o NUL "http://127.0.0.1:%PORT%/json/list" >nul 2>&1
if errorlevel 1 (
  timeout /t 1 /nobreak >nul
  goto WAIT
)

:INJECT
"%NODE_EXE%" "%HERE%start.mjs" --config "%HERE%config.json"
