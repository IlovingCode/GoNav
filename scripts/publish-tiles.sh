#!/bin/sh
# Publish data/tiles (built by scripts/build-tiles.mjs) to the gh-pages branch, which the
# side service reads through raw.githubusercontent.com (TILE_HOST in app-side/index.js).
# The branch holds only the tiles and is replaced on every publish, so it never grows.
set -e
cd "$(dirname "$0")/.."
REMOTE=$(git remote get-url origin)
WORK=$(mktemp -d)
mkdir -p "$WORK/tiles"
cp -R data/tiles/. "$WORK/tiles/"
cd "$WORK"
git init -q -b gh-pages
git add -A
git commit -q -m "Map tiles $(date -u +%Y-%m-%d)"
git push -f "$REMOTE" gh-pages
rm -rf "$WORK"
