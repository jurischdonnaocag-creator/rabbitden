#!/bin/bash
# Builds and checks the DMG for this Mac's own processor type.
# On an Intel Mac, --also-arm64 additionally packages the Apple silicon DMG.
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
work=$(mktemp -d); mount="$work/dmg"; mkdir "$mount"
trap 'hdiutil detach "$mount" -quiet 2>/dev/null || true; rm -rf "$work"' EXIT
# Packages one architecture, then copies the app out of the DMG the way a user would.
package() {
  CSC_IDENTITY_AUTO_DISCOVERY=false node node_modules/electron-builder/cli.js --mac dmg "--$1" --publish never
  node tools/check-release.cjs --artifacts-mac "$1"
  hdiutil attach "dist/RabbitDen-$version-mac-$1.dmg" -nobrowse -readonly -mountpoint "$mount" -quiet
  ditto "$mount/RabbitDen.app" "$work/$1/RabbitDen.app"
  hdiutil detach "$mount" -quiet
  codesign --verify --deep --strict --verbose=2 "$work/$1/RabbitDen.app"
  echo "$1 minimum macOS: $(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$work/$1/RabbitDen.app/Contents/Info.plist")"
}
package "$arch"
"$work/$arch/RabbitDen.app/Contents/MacOS/RabbitDen" --self-test "$work/report.json" & pid=$!
for _ in $(seq 60); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid"; echo 'Self-test timed out.' >&2; exit 1; fi
cat "$work/report.json"
node -e 'if(!JSON.parse(require("fs").readFileSync(process.argv[1])).passed)process.exit(1)' "$work/report.json"

# An Intel Mac can package for Apple silicon but cannot run the result: no self-test there.
if [ "${1:-}" = --also-arm64 ] && [ "$arch" = x64 ]; then
  rm -rf node_modules/electron/dist
  ELECTRON_INSTALL_ARCH=arm64 node node_modules/electron/install.js
  bash tools/fetch-core-mac.sh arm64
  package arm64
  echo 'arm64: packaged and inspected, NOT run.'
fi
