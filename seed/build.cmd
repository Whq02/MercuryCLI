@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0.."
set d=.mercury\seed
if not exist %d% mkdir %d%
set arch=%PROCESSOR_ARCHITECTURE%
if defined PROCESSOR_ARCHITEW6432 set arch=%PROCESSOR_ARCHITEW6432%
if /i "%arch%"=="AMD64" (
    set h=seed\windows-x64
    set isa=x64
    set site=seed\x64\site.forge
    set metal=seed\x64
) else if /i "%arch%"=="ARM64" (
    set h=seed\windows-arm64
    set isa=arm
    set site=seed\core\site.forge
    set metal=seed\metal
) else (
    echo seed\build.cmd needs Windows x86-64 or Windows arm64 1>&2
    exit /b 1
)
set a=%d%\climb.first
certutil -f -decodehex !h!\resolve.hex %d%\resolve.exe 12 >nul || goto failed
copy /b !h!\forge.!isa!+!h!\image.!isa! !a! >nul || goto failed
%d%\resolve.exe < !a! > %d%\forge.exe || goto failed
copy /b seed\core\runtime.forge+!h!\host.forge+seed\syntax\values.forge+seed\core\core.forge+!h!\pe.forge+seed\core\io.forge+seed\core\store.forge+!site!+seed\core\scan.forge+seed\core\names.forge+seed\core\expressions.forge+seed\core\statements.forge+!metal!\metal.forge+seed\core\binary.forge !a! >nul || goto failed
%d%\forge.exe < !a! > %d%\core.exe || goto failed
del !a!
set list=
set all=
for %%f in (compiler\*.qk) do (
    set n=%%~nf
    set skip=0
    if /i "!n:~0,3!"=="rt_" set skip=1
    for %%x in (json math shell spelt) do if /i "!n!"=="%%x" set skip=1
    if "!skip!"=="0" set list=!list! compiler/%%~nxf
    set all=!all! compiler/%%~nxf
)
if "%~1"=="check" (
    %d%\core.exe !list! >nul || goto failed
    exit /b 0
)
%d%\core.exe !list! > %d%\compiler.exe || goto failed
%d%\compiler.exe --one-system --from-seed .mercury/seed/quick-one.exe !all! || goto failed
%d%\quick-one.exe --fresh .mercury/seed/quick.exe !all! || goto failed
del %d%\quick-one.exe
exit /b 0
:failed
if exist !a! del !a!
exit /b 1
