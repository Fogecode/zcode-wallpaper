@echo off
setlocal
title Install Wallpaper Autostart

set "HERE=%~dp0"
set "SHORTCUT_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "TARGET=%HERE%autostart.bat"

echo.
echo  ===== Install Wallpaper Autostart =====
echo.
echo  This will create a shortcut in your Startup folder:
echo    %SHORTCUT_DIR%
echo.
echo  After reboot, ZCode will start WITH the debug port and
echo  the wallpaper injector will attach automatically.
echo.
echo  Press any key to install, or close this window to cancel.
echo.
pause >nul

if not exist "%TARGET%" (
  echo  [!] launch.bat not found next to this script.
  pause
  exit /b 1
)

powershell -NoProfile -Command ^
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut('%SHORTCUT_DIR%\ZCode Wallpaper.lnk');" ^
  "$s.TargetPath = '%TARGET%';" ^
  "$s.WorkingDirectory = '%HERE%';" ^
  "$s.WindowStyle = 7;" ^
  "$s.Description = 'Start ZCode with wallpaper';" ^
  "$s.Save()"

if errorlevel 1 (
  echo  [!] Failed to create the shortcut.
  pause
  exit /b 1
)

echo  [+] Installed: %SHORTCUT_DIR%\ZCode Wallpaper.lnk
echo.
echo  Note: WindowStyle = minimized, so the console will not pop up.
echo  To remove it later, run  uninstall-autostart.bat
echo.
pause
