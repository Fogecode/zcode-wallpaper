@echo off
setlocal
title ZCode Wallpaper - Cleanup

rem ============================================================
rem  Kill every wallpaper-related node process.
rem  ZCode itself is NOT touched.
rem
rem  Use it when:
rem    - an orphan panel-server still holds :8892 after ZCode restart
rem    - you want a clean slate before upgrading the plugin
rem  Note: killing inject.mjs removes the wallpaper until you run
rem        launch.bat again.
rem
rem  ASCII only on purpose (cmd code page).
rem ============================================================

echo.
echo  ===== Cleanup wallpaper processes =====
echo.
echo  Targets: inject.mjs / start.mjs / panel-server.mjs
echo  ZCode:   NOT touched
echo.

powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'panel-server\.mjs|inject\.mjs|start\.mjs' } | ForEach-Object { Write-Host ('  kill pid ' + $_.ProcessId); Stop-Process -Id $_.ProcessId -Force }"

echo.
echo  Done.
echo  - If you killed inject.mjs, the wallpaper is gone until launch.bat runs again.
echo  - If you killed panel-server, reopening the sidebar panel will start a fresh one.
echo.
pause
