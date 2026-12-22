@echo off
setlocal
cd /d "%~dp0.."
call build.cmd >nul || exit /b 1
"%CD%\.mercury\bin\quickls.exe" --install
exit /b %errorlevel%
