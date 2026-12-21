@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo 未找到 Node.js。请先安装 Node.js 20 或更高版本，再重新双击本文件。
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\electron\package.json" (
  echo.
  echo 首次启动：正在安装前端依赖，请稍候...
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo 依赖安装失败，请检查网络后重试，或先运行“安装依赖.cmd”。
    echo.
    pause
    exit /b 1
  )
)

node scripts\start.cjs
if errorlevel 1 (
  echo.
  echo 应用异常退出，请查看上方提示。
  echo.
  pause
  exit /b 1
)
