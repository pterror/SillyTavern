#!/usr/bin/env bash

# Make sure pwd is the directory of the script
cd "$(dirname "$0")"

if ! command -v bun > /dev/null 2>&1; then
    echo "Bun could not be found in PATH. Install it from https://bun.sh/" >&2
    exit 127
fi
if [ -f node_modules/.modules.yaml ] || [ -f node_modules/.package-lock.json ]
then
    rm -rf node_modules
fi
echo "Installing Electron Wrapper's Node Modules..."
bun install --frozen-lockfile --production

echo "Starting Electron Wrapper..."
bun run start "$@"
