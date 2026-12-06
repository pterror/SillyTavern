#!/usr/bin/env bash

cd "$(dirname "$0")" || exit 1
if ! command -v bun > /dev/null 2>&1; then
    echo "Bun could not be found in PATH. Install it from https://bun.sh/" >&2
    exit 127
fi
exec bun scripts/start.mjs "$@"
