@echo off
setlocal
pushd "%~dp0" || exit /b 1
set "PATH=%PATH%;%ProgramFiles%\nodejs;%USERPROFILE%\.cargo\bin"
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Node.js 24 is required. Install it from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
node.exe scripts\start.mjs
set "result=%ERRORLEVEL%"
popd
if not "%result%"=="0" pause
exit /b %result%
