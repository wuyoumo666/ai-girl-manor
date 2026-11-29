@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==================================================
echo   AI Girl Manor / AI娘庄园 · 推理对决 一键启动
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js！
  echo 请先前往 https://nodejs.org/ 下载并安装 Node.js 18+ (LTS 版本)，安装完后重新双击本文件。
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/3] 首次运行，正在安装依赖 (npm install)...
  call npm install
  if errorlevel 1 (
    echo [错误] 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)

if not exist "dist\index.html" (
  echo [2/3] 首次运行，正在构建前端页面 (npm run build)...
  call npm run build
  if errorlevel 1 (
    echo [错误] 前端构建失败，请查看上方报错信息。
    pause
    exit /b 1
  )
)

echo [3/3] 正在启动游戏服务，稍后自动打开浏览器 http://localhost:3001 ...
echo       （关闭本黑色窗口即可停止游戏服务）
echo.
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:3001"
node server/index.js

echo.
echo 服务已停止。如果刚才是端口被占用，请关闭旧窗口后再重新双击。
pause
