@echo off
setlocal
pushd "%~dp0" || exit /b 1
where bun >nul 2>&1
if errorlevel 1 (
    echo Bun could not be found in PATH. Install it from https://bun.sh/
    set "START_EXIT_CODE=127"
    goto end
)
bun scripts\start.mjs %*
set "START_EXIT_CODE=%errorlevel%"
:end
pause
popd
exit /b %START_EXIT_CODE%
