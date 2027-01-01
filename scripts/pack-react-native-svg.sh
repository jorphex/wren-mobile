#!/usr/bin/env bash
# Drop this repack when Expo's react-native-svg ships a patched selector chain.
# Rebuild with GNU tar and gzip, then compare the result with the tracked archive.
set -euo pipefail
unset NODE_CHANNEL_FD NODE_CHANNEL_SERIALIZATION_MODE
cd "$(dirname "$0")/.."
name=react-native-svg
version=15.15.4
integrity='boT/vIRgj6zZKBpfTPJJiYWMbZE9duBMOwPK6kCSTgxsS947IFMOq9OgIFkpWZTB7t229H24pDRkh3W9ZK/J1A=='
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT

npm pack --silent --ignore-scripts --pack-destination "$tmp" "$name@$version"
archive="$tmp/$name-$version.tgz"
if [[ $(openssl dgst -sha512 -binary "$archive" | openssl base64 -A) != "$integrity" ]]; then
  echo "Unexpected upstream $name archive" >&2
  exit 1
fi
tar -xzf "$archive" -C "$tmp" --exclude='package/css' --exclude='package/src/css' --exclude='package/lib/*/css'
node - "$tmp/package/package.json" <<'JS'
const fs = require('node:fs');
const path = process.argv[2];
const pkg = JSON.parse(fs.readFileSync(path, 'utf8'));
pkg.files = pkg.files.filter(file => file !== 'css');
delete pkg.dependencies['css-select'];
delete pkg.dependencies['css-tree'];
fs.writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n');
JS
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode='u+rwX,go+rX,go-w' \
  -C "$tmp" -cf - package | gzip -n -9 > "$tmp/no-css.tgz"
mv "$tmp/no-css.tgz" "vendor/$name-$version-no-css.tgz"
