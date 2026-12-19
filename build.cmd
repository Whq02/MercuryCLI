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
set changed=0
if exist .mercury\bin\builder.exe if /i not "!from!"=="compiler" (
    for %%f in (compiler\*.qk) do fc /b "%%f" "!from!\%%~nxf" >nul 2>nul || set changed=1
    for %%f in (!from!\*.qk) do if not exist "compiler\%%~nxf" set changed=1
)
if "!changed!"=="0" (
    !quick! .mercury\bin\builder.exe library\builder.qk library\seedstop.qk library\modelCatalogue.qk library\ste100.qk library\steWords.qk !list! || exit /b 1
)
.mercury\bin\builder.exe %*
