#!/usr/bin/env bash
# Copies the game client into the APK and bundles Three.js locally so the app works offline.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WWW="$ROOT/android/app/src/main/assets/www"
THREE_VERSION="0.160.0"
rm -rf "$WWW"; mkdir -p "$WWW"
cp -r "$ROOT/public/." "$WWW/"
rm -f "$WWW/service-worker.js"

# --- bundle Three.js (build + the example modules the game imports) ---
TMP="$(mktemp -d)"; ( cd "$TMP" && npm pack "three@$THREE_VERSION" --silent >/dev/null && tar -xzf three-*.tgz )
V="$WWW/vendor/three"; mkdir -p "$V/build" "$V/examples/jsm/libs"
cp "$TMP/package/build/three.module.js" "$V/build/"
for d in loaders exporters utils curves math; do cp -r "$TMP/package/examples/jsm/$d" "$V/examples/jsm/"; done
cp "$TMP/package/examples/jsm/libs/fflate.module.js" "$V/examples/jsm/libs/"
cp "$TMP/package/LICENSE" "$V/LICENSE"
sed -i "s#https://cdn.jsdelivr.net/npm/three@$THREE_VERSION/build/three.module.js#./vendor/three/build/three.module.js#; s#https://cdn.jsdelivr.net/npm/three@$THREE_VERSION/examples/jsm/#./vendor/three/examples/jsm/#" "$WWW/index.html"
grep -q 'vendor/three/build' "$WWW/index.html" || { echo "import map rewrite failed"; exit 1; }

# --- app config: optional default server from the GEMFALL_SERVER_URL repo variable ---
{
  echo "window.GEMFALL_APP = true;"
  if [ -n "${GEMFALL_SERVER_URL:-}" ]; then
    echo "window.GEMFALL_SERVERS = [{ id: 'main', name: '${GEMFALL_SERVER_NAME:-Gemfall Server}', region: 'main', url: '${GEMFALL_SERVER_URL%/}' }];"
  else
    echo "window.GEMFALL_SERVERS = [];"
  fi
} > "$WWW/config.js"
echo "Web assets ready: $(du -sh "$WWW" | cut -f1)"
