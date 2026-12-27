#!/bin/bash
# Builds and checks the DMG for this Mac's own processor type.
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(uname -s)" = Darwin ] || { echo 'This script needs macOS.' >&2; exit 1; }
arch=$(node -p process.arch); version=$(node -p "require('./package.json').version")
command -v pnpm >/dev/null || { echo 'Install pnpm 11.25.0 first: npm install -g pnpm@11.25.0' >&2; exit 1; }
pnpm install --ignore-scripts --node-linker=hoisted --frozen-lockfile
node node_modules/electron/install.js
bash tools/fetch-core-mac.sh "$arch"
"bin/mac-$arch/sing-box" version
node --test test/*.test.cjs
CSC_IDENTITY_AUTO_DISCOVERY=false node node_modules/electron-builder/cli.js --mac dmg "--$arch" --publish never
node tools/check-release.cjs --artifacts-mac "$arch"

# Install from the DMG the way a user would, then run the packaged self-test.
work=$(mktemp -d); mount="$work/dmg"; mkdir "$mount"
trap 'hdiutil detach "$mount" -quiet 2>/dev/null || true; rm -rf "$work"' EXIT
hdiutil attach "dist/RabbitDen-$version-mac-$arch.dmg" -nobrowse -readonly -mountpoint "$mount" -quiet
ditto "$mount/RabbitDen.app" "$work/RabbitDen.app"
codesign --verify --deep --strict --verbose=2 "$work/RabbitDen.app"
echo "minimum macOS: $(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$work/RabbitDen.app/Contents/Info.plist")"
"$work/RabbitDen.app/Contents/MacOS/RabbitDen" --self-test "$work/report.json" & pid=$!
for _ in $(seq 60); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid"; echo 'Self-test timed out.' >&2; exit 1; fi
cat "$work/report.json"
node -e 'if(!JSON.parse(require("fs").readFileSync(process.argv[1])).passed)process.exit(1)' "$work/report.json"
