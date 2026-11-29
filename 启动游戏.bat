@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==================================================
echo   AI Girl Manor - AI娘庄园推理对决 一键启动
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 goto :no_node

if not exist "node_modules" goto :do_install
goto :check_build

:do_install
echo [1/3] 首次运行，正在安装依赖 npm install ...
call npm install
if errorlevel 1 goto :install_fail

:check_build
if not exist "dist\index.html" goto :do_build
goto :start_server

:do_build
echo [2/3] 首次运行，正在构建前端页面 npm run build ...
call npm run build
if errorlevel 1 goto :build_fail

:start_server
echo [3/3] 正在启动游戏服务，2 秒后自动打开浏览器 http://localhost:3001 ...
echo       提示：关闭本窗口即可停止游戏服务。
echo.
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://localhost:3001'"
node server/index.js
echo.
echo 服务已停止。如果刚才是 3001 端口被占用，请先关闭旧窗口再重新双击。
pause
exit /b 0

:no_node
echo [错误] 未检测到 Node.js！
echo 请先前往 https://nodejs.org/ 下载并安装 Node.js 18+ LTS 版本，装好后重新双击本文件。
echo.
pause
exit /b 1

:install_fail
echo [错误] 依赖安装失败，请检查网络连接后重试。
echo.
pause
exit /b 1

:build_fail
echo [错误] 前端构建失败，请查看上方报错信息。
echo.
pause
exit /b 1
