#!/usr/bin/env bash
# Fetch Satoshi (headings in the default brand) into video/fonts/. Its free licence does not allow
# redistributing the file, so it is downloaded at install time and gitignored. Without it, Inter is used.
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/fonts"; mkdir -p "$dir"
url="$(curl -fsS -A 'Mozilla/5.0 Chrome/120' 'https://api.fontshare.com/v2/css?f[]=satoshi@700' | grep -oE "//[^')]+\.woff2" | head -1)"
[ -n "$url" ] || { echo "could not find the Satoshi download" >&2; exit 1; }
curl -fsS "https:$url" -o "$dir/Satoshi-Bold.woff2"
[ "$(head -c 4 "$dir/Satoshi-Bold.woff2")" = wOF2 ] || { rm -f "$dir/Satoshi-Bold.woff2"; echo "that was not a font file" >&2; exit 1; }
echo "saved $dir/Satoshi-Bold.woff2"
