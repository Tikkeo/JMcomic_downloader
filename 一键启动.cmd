@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
set "JMC_VENDOR_DIR="
set "JMC_USER_DATA_DIR="
set "JMC_RUNTIME_DIR="
set "JMC_DEFAULT_OUTPUT_DIR="
set "JMC_NO_SANDBOX="

cd /d "%~dp0dist\win-unpacked"
if errorlevel 1 (
  echo.
  echo Cannot find dist\win-unpacked. Please make sure the project folder is complete.
  echo.
  pause
  exit /b 1
)

set "APP="
for %%F in (*.exe) do set "APP=%%~fF"
if not defined APP (
  echo.
  echo Application exe not found. Please make sure the folder is complete.
  echo.
  pause
  exit /b 1
)

rem Keep Electron temporary files local, in case the system TEMP folder is not writable.
set "TEMP=%CD%\.launch-temp"
set "TMP=%CD%\.launch-temp"
if not exist "%TEMP%" mkdir "%TEMP%" >nul 2>nul

rem Compatibility mode. The UI loads only local files with context isolation and Node integration disabled.
"%APP%" --no-sandbox
if errorlevel 1 (
  echo.
  echo The application exited unexpectedly. Please screenshot this window for support.
  echo.
  pause
  exit /b 1
)
exit /b 0
