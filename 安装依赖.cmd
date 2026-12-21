@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="

where node >nul 2>nul
if errorlevel 1 (
  echo 未找到 Node.js，请先安装 Node.js 20 或更高版本。
  pause
  exit /b 1
)

echo [1/3] 安装前端依赖...
call npm install --no-audit --no-fund
if errorlevel 1 goto :fail

echo.
echo [2/3] 确认 Electron 运行时...
if not exist "node_modules\electron\dist\electron.exe" (
  node node_modules\electron\install.js
  if errorlevel 1 goto :fail
)

echo.
echo [3/3] 安装 Python 依赖到 vendor 目录（需要 Python 3.14）...
set "PY_CMD="
py -3.14 -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY_CMD=py -3.14"
if not defined PY_CMD (
  python -c "import sys" >nul 2>nul
  if not errorlevel 1 set "PY_CMD=python"
)
if not defined PY_CMD (
  echo 未找到 Python。请先安装 Python 3.14，并在安装时勾选 “Add python.exe to PATH”。
  goto :fail
)

%PY_CMD% -m pip install --no-cache-dir --target vendor -r requirements.txt
if errorlevel 1 (
  echo.
  echo 提示：若上面的 Python 版本不是 3.14，请手动运行：
  echo   py -3.14 -m pip install --no-cache-dir --target vendor -r requirements.txt
  goto :fail
)

echo.
echo 安装完成。现在可以双击“启动下载器.cmd”了。
echo.
pause
exit /b 0

:fail
echo.
echo 安装没有完成，请查看上方错误信息。
echo.
pause
exit /b 1
