@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
if not exist .mercury\bin mkdir .mercury\bin
set quick=quick.exe
set from=compiler
if exist .mercury\quick.exe if exist .mercury\quick.src\main.qk (
    set quick=.mercury\quick.exe
    set from=.mercury\quick.src
)
set list=
for %%f in (!from!\*.qk) do if /i not "%%~nxf"=="main.qk" set list=!list! %%f
!quick! .mercury\bin\builder.exe library\builder.qk library\seedstop.qk !list! || exit /b 1
.mercury\bin\builder.exe %*
