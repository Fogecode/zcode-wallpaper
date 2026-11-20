@echo off
chcp 65001 >nul
setlocal
title ZCode 个人插件市场

rem ============================================================
rem  本地插件市场服务（只监听 127.0.0.1）
rem  用法：serve.bat        默认 8898
rem        serve.bat 9000   自定义端口
rem
rem  为什么从 8899 改到 8898：
rem    8899 被 Claudecode 的「图表服务」占着（项目文档/图表 静态站），
rem    撞端口 → 市场返回 404 → 插件市场刷新报「连接失败」。
rem ============================================================

rem  NODE_EXE: prefer node from PATH; edit this line if node is elsewhere.
set "NODE_EXE="
where node >nul 2>nul && set "NODE_EXE=node"
if not defined NODE_EXE set "NODE_EXE=C:\Path\To\node.exe"
if not exist "%NODE_EXE%" (
  echo  [!] node not found. Edit this .bat and point NODE_EXE at your node.exe.
  pause
  exit /b 1
)
set "PORT=8898"
if not "%~1"=="" set "PORT=%~1"
set "MARKET_PORT=%PORT%"

if not exist "%~dp0marketplace.json" (
  echo  [!] 还没构建产物，正在自动构建...
  echo.
  "%NODE_EXE%" "%~dp0build.mjs"
  if errorlevel 1 (
    echo  [!] 构建失败，请检查上面的报错。
    pause
    exit /b 1
  )
)

echo.
"%NODE_EXE%" "%~dp0market-server.mjs"
echo.
pause
