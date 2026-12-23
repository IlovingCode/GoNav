#!/bin/sh
# Publish data/tiles (scripts/build-tiles.mjs) and data/search (scripts/build-search.mjs)
# to the gh-pages branch, which the side service reads through raw.githubusercontent.com
# (TILE_HOST, SEARCH_HOST in app-side/index.js). The branch holds only these and is
# replaced on every publish, so it never grows.
set -e
cd "$(dirname "$0")/.."
REMOTE=$(git remote get-url origin)
WORK=$(mktemp -d)
mkdir -p "$WORK/tiles" "$WORK/search"
cp -R data/tiles/. "$WORK/tiles/"
cp -R data/search/. "$WORK/search/"
cd "$WORK"
git init -q -b gh-pages
git add -A
git commit -q -m "Map tiles and search $(date -u +%Y-%m-%d)"
git push -f "$REMOTE" gh-pages
rm -rf "$WORK"
