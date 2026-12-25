#!/bin/sh
# Builds the Spear website with its live demo: demo/site (the landing page) plus the real web client,
# patched to talk to a small Matrix server that runs inside the visitor's browser (demo/src).
#
# Usage: demo/build.sh [output folder]      (default: demo/out)
#   SPEAR_DEMO_BASE=/Spear/demo/   where the demo is served from (GitHub Pages: /<repo>/demo/)
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
demo=$root/demo
out=${1:-$demo/out}
work=$root/.forks/demo-client
base=${SPEAR_DEMO_BASE:-/Spear/demo/}

# 1. The client as the server builds it (upstream Cinny + our patches and files), in its own folder.
if [ ! -d "$work/.git" ]; then
  sh "$root/scripts/fork.sh" prepare client "$work"
  for p in $(cd "$demo/patches" && find . -name '*.patch' | LC_ALL=C sort); do
    git -C "$work" apply --whitespace=nowarn "$demo/patches/$p" || { echo "demo patch failed: $p" >&2; exit 1; }
  done
fi
mkdir -p "$work/src/demo"
cp "$demo"/src/*.ts "$work/src/demo/"
sed -i "s|base: '[^']*'|base: '$base'|" "$work/build.config.ts"

# 2. Build it.
cd "$work"
[ -d node_modules ] || npm ci --no-audit --no-fund
NODE_OPTIONS=--max_old_space_size=6144 npx vite build

# 3. Put the site together.
rm -rf "$out"
mkdir -p "$out/img"
cp "$demo/site/index.html" "$demo/site/style.css" "$out/"
cp "$root"/assets/screenshots/* "$out/img/"
cp "$root/assets/spear-icon.svg" "$root/assets/spear-icon-192.png" "$out/img/"
cp -r "$work/dist" "$out/demo"
find "$out/demo" -name '*.map' -delete
cp -r "$demo/media" "$out/demo/demo-media"
# Calls: a stand-in page where Element Call would be (there's no media server in the demo).
rm -rf "$out/demo/public/element-call"
mkdir -p "$out/demo/public/element-call"
cp "$demo/call/index.html" "$out/demo/public/element-call/"
# The demo is a modified Cinny (AGPL-3.0): ship its license; the source is this repository.
cp "$work/LICENSE" "$out/demo/LICENSE"
touch "$out/.nojekyll"
echo "site ready in $out"
