@echo off
setlocal
title ZCode Wallpaper Launcher

rem ============================================================
rem  ZCode Wallpaper Launcher
rem  1. If ZCode already has the debug port open -> inject directly
rem  2. If ZCode is running WITHOUT the port -> ask, then close
rem     and restart it with --remote-debugging-port
rem  3. If ZCode is not running -> start it with the port
rem  Then attach the injector in watch mode.
rem
rem  NOTE: this file is intentionally ASCII-only. UTF-8 Chinese
rem  inside .bat files breaks cmd parsing under the default code page.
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

echo.
echo  ===== ZCode Wallpaper Launcher =====
echo.

rem ---------- 0a. injector already running? ----------
rem  Double-clicking twice would otherwise start a second injector (double
rem  logging, double video stream) and could taskkill ZCode again.
if not exist "%HERE%cache\inject.lock" goto NO_LOCK
set /p LOCKPID=<"%HERE%cache\inject.lock"
if not defined LOCKPID goto NO_LOCK
tasklist /FI "PID eq %LOCKPID%" /NH 2>nul | find /I "%LOCKPID%" >nul
if errorlevel 1 goto NO_LOCK
echo  [!] Wallpaper injector is already running ^(pid %LOCKPID%^).
echo      Nothing to do. Close this window.
echo      If that is wrong, delete cache\inject.lock and retry.
echo.
pause
exit /b 0
:NO_LOCK

rem ---------- 0. port already open? ----------
curl -s -m 1 -o NUL "http://127.0.0.1:%PORT%/json/list" >nul 2>&1
if not errorlevel 1 (
  echo  [+] Debug port %PORT% is already open.
  goto INJECT
)

rem ---------- 1. running without the port? ----------
tasklist /FI "IMAGENAME eq ZCode.exe" /NH 2>nul | find /I "ZCode.exe" >nul
if not errorlevel 1 (
  echo  [!] ZCode is running WITHOUT the debug port.
  echo.
  echo      To inject the wallpaper, ZCode must be restarted with
  echo      --remote-debugging-port=%PORT%.
  echo.
  echo      This will CLOSE the current ZCode window and reopen it.
  echo      Chat history is kept on disk.
  echo.
  echo      Press any key to restart ZCode now,
  echo      or close this window to cancel.
  echo.
  pause >nul
  echo  [*] Closing ZCode ...
  taskkill /F /IM ZCode.exe >nul 2>&1
  timeout /t 2 /nobreak >nul
)

if not exist "%ZCODE_EXE%" (
  echo  [!] ZCode not found: %ZCODE_EXE%
  echo      Edit ZCODE_EXE at the top of this file.
  echo.
  pause
  exit /b 1
)

rem ---------- 2. start with port ----------
echo  [*] Starting ZCode with debug port %PORT% ...
start "" "%ZCODE_EXE%" --remote-debugging-port=%PORT%

echo  [*] Waiting for the debug port ...
set /a TRIES=0
:WAIT
set /a TRIES+=1
if %TRIES% GTR 90 (
  echo  [!] Timeout after 90s. ZCode may have failed to start,
  echo      or the flag was ignored.
  echo.
  pause
  exit /b 1
)
curl -s -m 1 -o NUL "http://127.0.0.1:%PORT%/json/list" >nul 2>&1
if errorlevel 1 (
  timeout /t 1 /nobreak >nul
  goto WAIT
)
echo  [+] Port ready after %TRIES%s.

rem ---------- 3. inject ----------
:INJECT
echo  [*] Injecting wallpaper ...
echo  [i] If this window starts scrolling endlessly, just close it.
echo      Closing it stops the injector only; ZCode keeps running.
echo.
"%NODE_EXE%" "%HERE%start.mjs" --config "%HERE%config.json"

echo.
echo  [*] Injector stopped.
pause
