#!/bin/bash
# Usage: tools/fetch-core-mac.sh arm64|x64
set -euo pipefail
version=1.14.10
case "${1:-}" in
  arm64) goarch=arm64; hash=6a50c4b429911288d4a204d26d17030f113bd2158d0aa4493960baba52740675 ;;
  x64) goarch=amd64; hash=f76d7c2a27e2034f142d94b59f3fdd986822dc5ed7b970925e2098704731a993 ;;
  *) echo 'usage: fetch-core-mac.sh arm64|x64' >&2; exit 2 ;;
esac
root=$(cd "$(dirname "$0")/.." && pwd)
out="$root/bin/mac-$1"; cache="$root/tools/downloads"; name="sing-box-$version-darwin-$goarch"
mkdir -p "$out" "$cache"
sha() { if command -v shasum >/dev/null; then shasum -a 256 "$1"; else sha256sum "$1"; fi | cut -d' ' -f1; }
if [ ! -f "$cache/$name.tar.gz" ] || [ "$(sha "$cache/$name.tar.gz")" != "$hash" ]; then
  curl -fL --retry 3 -sS -o "$cache/$name.tar.gz" "https://github.com/SagerNet/sing-box/releases/download/v$version/$name.tar.gz"
fi
[ "$(sha "$cache/$name.tar.gz")" = "$hash" ] || { echo 'Official sing-box archive checksum mismatch.' >&2; exit 1; }
tar -xzf "$cache/$name.tar.gz" -C "$out" --strip-components 1 "$name/sing-box"
chmod 755 "$out/sing-box"
source="sing-box-$version-source.tar.gz"
if [ -f "$root/bin/$source" ]; then cp "$root/bin/$source" "$out/$source"
else curl -fL --retry 3 -sS -o "$out/$source" "https://api.github.com/repos/SagerNet/sing-box/tarball/v$version"; fi
cp "$root/bin/LICENSE-sing-box.txt" "$root/bin/COPYING-GPL-3.0.txt" "$out/"
cat > "$out/sing-box-release.json" <<JSON
{
  "name": "sing-box",
  "version": "$version",
  "platform": "darwin-$goarch",
  "release": "https://github.com/SagerNet/sing-box/releases/tag/v$version",
  "archive": "$name.tar.gz",
  "sha256": "$hash",
  "license": "GPL-3.0-or-later",
  "source": "$source"
}
JSON
echo "sing-box $version darwin-$goarch ready."
