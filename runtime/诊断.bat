@echo off
chcp 65001 >nul
setlocal
title ZCode 壁纸 · 诊断

rem ============================================================
rem  诊断：找出注入后仍然是"实心不透明"的大块区域
rem  用法：用 launch.bat 启动过 ZCode 之后运行本脚本
rem ============================================================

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
echo  ===== ZCode 壁纸诊断 =====
echo.

curl -s -m 2 -o NUL "http://127.0.0.1:%PORT%/json/list" 2>nul
if errorlevel 1 (
  echo  [!] 连不上调试端口 %PORT%。
  echo      请先用 launch.bat 启动 ZCode（或手动带 --remote-debugging-port=%PORT% 启动）。
  echo.
  pause
  exit /b 1
)

"%NODE_EXE%" "%HERE%inject.mjs" --port %PORT% --probe --screenshot "%HERE%preview\probe.png"

echo.
echo  [*] 截图已存到 preview\probe.png（可以直观看到哪块不透明）
echo.
pause
