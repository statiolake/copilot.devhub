#!/bin/sh
# Puts GitHub's Copilot language server under server/: the npm package
# @github/copilot-language-server at the version package.json pins
# (`copilotLanguageServer`), its tarball checked against the pinned sha512
# integrity before anything is unpacked. Its whole dist/ is kept, as its
# README asks, with its LICENSE (MIT) beside it. DevHub runs
# server/dist/language-server.js on its own Electron as Node; nothing is
# downloaded while DevHub runs.
set -eu
cd "$(dirname "$0")/.."
version=$(node -p 'require("./package.json").copilotLanguageServer.version')
integrity=$(node -p 'require("./package.json").copilotLanguageServer.integrity')
url="https://registry.npmjs.org/@github/copilot-language-server/-/copilot-language-server-$version.tgz"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL "$url" -o "$work/server.tgz"
actual="sha512-$(openssl dgst -sha512 -binary "$work/server.tgz" | base64 | tr -d '\n')"
if [ "$actual" != "$integrity" ]; then
  echo "fetch-server: $url is $actual, not the pinned $integrity" >&2
  exit 1
fi
mkdir "$work/unpacked"
tar -xzf "$work/server.tgz" -C "$work/unpacked"
test -f "$work/unpacked/package/dist/language-server.js" || {
  echo "fetch-server: the package has no dist/language-server.js" >&2
  exit 1
}
rm -rf server
mkdir server
cp -R "$work/unpacked/package/dist" server/dist
cp "$work/unpacked/package/LICENSE" server/LICENSE
# dist/ is CommonJS. Node takes a .js file's module type from the nearest
# package.json above it, which would otherwise be whatever lies above the
# extension's directory (this repository's says "module"): say it here.
printf '{\n  "name": "@github/copilot-language-server",\n  "version": "%s",\n  "private": true,\n  "type": "commonjs"\n}\n' "$version" > server/package.json
echo "server/: @github/copilot-language-server $version"
