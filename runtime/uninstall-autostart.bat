@echo off
setlocal
title Remove Wallpaper Autostart

set "SHORTCUT_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "LINK=%SHORTCUT_DIR%\ZCode Wallpaper.lnk"

echo.
echo  ===== Remove Wallpaper Autostart =====
echo.

if not exist "%LINK%" (
  echo  [i] Nothing to remove (no shortcut found).
  echo.
  pause
  exit /b 0
)

del /q "%LINK%" 2>nul
if exist "%LINK%" (
  echo  [!] Failed to delete: %LINK%
  pause
  exit /b 1
)

echo  [+] Removed: %LINK%
echo.
pause
