@echo off
pushd %~dp0
if exist "node_modules\.modules.yaml" rmdir /s /q node_modules
if exist "node_modules\.package-lock.json" rmdir /s /q node_modules
call bun install --frozen-lockfile --production
call bun run start server.js %*
pause
popd
