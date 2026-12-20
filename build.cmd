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
set stale=
if /i not "!from!"=="compiler" for %%f in (!from!\*.qk) do if not exist "compiler\%%~nxf" set stale=1
if /i not "!from!"=="compiler" for %%f in (compiler\rt_*.qk) do if not exist "!from!\%%~nxf" set stale=1
if defined stale (
    set quick=quick.exe
    set from=compiler
)
set list=
for %%f in (compiler\*.qk) do (
  set name=%%~nxf
  if /i not "!name!"=="main.qk" if /i not "!name:~0,3!"=="rt_" if /i not "!name!"=="layout.qk" if /i not "!name!"=="shell.qk" if /i not "!name!"=="faults.qk" set list=!list! %%f
)
for %%f in (!from!\rt_*.qk !from!\layout.qk !from!\faults.qk !from!\shell.qk) do if exist "%%f" set list=!list! %%f
set helpers=library\builder.qk library\mercurySources.qk library\seedstop.qk library\modelCatalogue.qk library\ste100.qk library\steWords.qk
set saved=.mercury\builder.src
set builder=.mercury\bin\builder.exe
set rebuild=0
if /i "!from!"=="compiler" set rebuild=1
if not exist "!builder!" set rebuild=1
if not exist "!saved!\recipe" set rebuild=1
if "!rebuild!"=="0" (
    fc /b "!quick!" "!saved!\quick.exe" >nul 2>nul || set rebuild=1
    fc /b "!builder!" "!saved!\builder.exe" >nul 2>nul || set rebuild=1
    fc /b build.cmd "!saved!\recipe" >nul 2>nul || set rebuild=1
    for %%f in (compiler\*.qk) do fc /b "%%f" "!from!\%%~nxf" >nul 2>nul || set rebuild=1
  for %%f in (!from!\*.qk) do if not exist "compiler\%%~nxf" set rebuild=1
  for %%f in (!helpers!) do fc /b "%%f" "!saved!\%%f" >nul 2>nul || set rebuild=1
    for %%f in (!from!\*.qk) do fc /b "%%f" "!saved!\tools\%%~nxf" >nul 2>nul || set rebuild=1
    for %%f in (!saved!\tools\*.qk) do if not exist "!from!\%%~nxf" set rebuild=1
)
if "!rebuild!"=="1" (
    !quick! .mercury\bin\builder-next.exe !helpers! !list! || exit /b 1
    move /y .mercury\bin\builder-next.exe "!builder!" >nul || exit /b 1
    if exist "!saved!" rmdir /s /q "!saved!"
    if /i not "!from!"=="compiler" (
        mkdir "!saved!\library" "!saved!\tools" || exit /b 1
        copy /y "!quick!" "!saved!\quick.exe" >nul || exit /b 1
        copy /y "!builder!" "!saved!\builder.exe" >nul || exit /b 1
        copy /y "!from!\*.qk" "!saved!\tools\" >nul || exit /b 1
        for %%f in (!helpers!) do copy /y "%%f" "!saved!\library\" >nul || exit /b 1
        copy /y build.cmd "!saved!\recipe" >nul || exit /b 1
    )
)
"!builder!" %*
if "%errorlevel%"=="75" if "%~1"=="check" if "%~2"=="--watch" .mercury\climb\builder.exe %*
