#!/bin/sh
# Packs the extension into FILE (default: devhub-extension.tgz): its
# manifest, its built ui part (dist/, scripts/devhub-bundle.sh) and the
# pinned Copilot language server (server/, scripts/fetch-server.sh). DevHub
# pins the release's asset by its sha256.
set -eu
cd "$(dirname "$0")/.."
file=$(cd "$(dirname "${1:-devhub-extension.tgz}")" && pwd)/$(basename "${1:-devhub-extension.tgz}")
test -f manifest.json || { echo "devhub-extension: no manifest.json" >&2; exit 1; }
scripts/devhub-bundle.sh
scripts/fetch-server.sh
test -f dist/ui.js || { echo "devhub-extension: dist/ui.js was not built" >&2; exit 1; }
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp manifest.json LICENSE "$stage/"
cp -R dist "$stage/dist"
cp -R server "$stage/server"
# A reproducible archive: fixed order, owner and times.
tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -C "$stage" -cf - . | gzip -n > "$file"
echo "$file"
