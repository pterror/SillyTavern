#!/usr/bin/env bash
# Packs the interact packages SillyTavern uses, at the given commit of github.com/pterror/interact, into
# vendor/interact/: `scripts/pack-interact.sh <commit>`, then `bun install` to take them.
set -euo pipefail

commit=${1:?usage: scripts/pack-interact.sh <interact commit>}
packages=(behavior bindings dom keybinds keybinds-settings list markdown menus solid text widgets)

root=$(cd "$(dirname "$0")/.." && pwd)
out="$root/vendor/interact"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

git clone --quiet https://github.com/pterror/interact.git "$work/interact"
git -C "$work/interact" checkout --quiet "$commit"

rm -rf "$out"
mkdir -p "$out"
for name in "${packages[@]}"; do
    (cd "$work/interact/packages/$name" && bun pm pack --quiet --destination "$out" > /dev/null)
done
echo "$commit" > "$out/COMMIT"
