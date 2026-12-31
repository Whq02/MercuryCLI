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
if "!quick!"=="quick.exe" (
    set sources=
    for %%f in (compiler\*.qk) do set sources=!sources! %%f
    quick.exe --check !sources! >nul 2>nul || (
        >&2 echo the build makes the compiler
        call seed\build.cmd || goto :failed
        set quick=.mercury\seed\quick.exe
    )
)
set helpers=library\builder.qk library\mercurySources.qk library\seedstop.qk library\modelCatalogue.qk library\ste100.qk library\steWords.qk library\reference.qk library\sourcepack.qk library\zstd.qk library\wasm.qk
set saved=.mercury\builder.src
set builder=.mercury\bin\builder.exe
set rebuild=0
if /i "!from!"=="compiler" set rebuild=1
if not exist "!builder!" set rebuild=1
if not exist "!saved!\recipe" set rebuild=1
if "!rebuild!"=="0" (
    comp /m "!quick!" "!saved!\quick.exe" >nul 2>nul || set rebuild=1
    comp /m "!builder!" "!saved!\builder.exe" >nul 2>nul || set rebuild=1
    comp /m build.cmd "!saved!\recipe" >nul 2>nul || set rebuild=1
    comp /m "compiler\*.qk" "!from!\*.qk" >nul 2>nul || set rebuild=1
    for %%f in (!from!\*.qk) do if not exist "compiler\%%~nxf" set rebuild=1
    for %%f in (!helpers!) do comp /m "%%f" "!saved!\%%f" >nul 2>nul || set rebuild=1
    comp /m "!from!\*.qk" "!saved!\tools\*.qk" >nul 2>nul || set rebuild=1
    for %%f in (!saved!\tools\*.qk) do if not exist "!from!\%%~nxf" set rebuild=1
)
if "!rebuild!"=="1" (
    set keep=0
    if /i not "!from!"=="compiler" set keep=1
    if "!quick!"==".mercury\seed\quick.exe" set keep=1
    if exist "!saved!" rmdir /s /q "!saved!"
    set output=.mercury\bin\builder-next.exe
    if "!keep!"=="1" (
        mkdir "!saved!\library" "!saved!\tools" || goto :failed
        copy /y "!quick!" "!saved!\quick.exe" >nul || goto :failed
        copy /y "!from!\*.qk" "!saved!\tools\" >nul || goto :failed
        for %%f in (!helpers!) do copy /y "%%f" "!saved!\library\" >nul || goto :failed
        pushd "!saved!" || goto :failed
        set quick=.\quick.exe
        set from=tools
        set output=..\bin\builder-next.exe
    )
    set list=
    for %%f in (!from!\*.qk) do if /i not "%%~nxf"=="main.qk" set list=!list! %%f
    !quick! !output! !helpers! !list!
    set result=!errorlevel!
    if "!keep!"=="1" popd
    if not "!result!"=="0" goto :failed
    move /y .mercury\bin\builder-next.exe "!builder!" >nul || goto :failed
    if "!keep!"=="1" (
        copy /y "!builder!" "!saved!\builder.exe" >nul || goto :failed
        copy /y build.cmd "!saved!\recipe" >nul || goto :failed
    )
)
"!builder!" %*
if "%errorlevel%"=="75" if "%~1"=="check" if "%~2"=="--watch" .mercury\climb\builder.exe %*
exit /b %errorlevel%
:failed
exit /b 1
