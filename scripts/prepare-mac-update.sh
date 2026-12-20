#!/bin/bash
# Stage a Squirrel.Mac ZIP and feed without publishing either.
set -euo pipefail
cd "$(dirname "$0")/.."
app="${1:?Pass the path to the signed and stapled Markdown Magic.app}"
version=$(node -p 'require("./package.json").version')
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$(basename "$app")" == "Markdown Magic.app" ]]
plist="$app/Contents/Info.plist"
[[ $(plutil -extract CFBundleIdentifier raw "$plist") == com.mediapublishing.markdown-magic ]]
[[ $(plutil -extract CFBundleShortVersionString raw "$plist") == "$version" ]]
[[ $(plutil -extract CFBundleVersion raw "$plist") == "$version" ]]
[[ $(lipo -archs "$app/Contents/MacOS/Markdown Magic") == arm64 ]]
codesign --verify --strict --deep -R='anchor apple generic and certificate leaf[subject.OU] = "F7ZC4PZ39V" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app"
xcrun stapler validate "$app"
spctl --assess --type execute -vv "$app"
out="release/updates/$version"
mkdir -p release/updates
mkdir "$out"
zip="Markdown-Magic-$version-arm64.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$out/$zip"
(
  cd "$out"
  shasum -a 256 "$zip" > SHA256SUMS-update.txt
  node --input-type=module - "$version" "$zip" <<'JS'
import { readFileSync, statSync, writeFileSync } from 'node:fs';
const [version, file] = process.argv.slice(2);
const updateTo = {
  version, name: version, pub_date: new Date().toISOString(),
  url: 'https://github.com/MediaPublishing/markdown-magic/releases/download/v' + version + '/' + file,
  sha256: readFileSync('SHA256SUMS-update.txt', 'utf8').split(' ')[0],
  size: statSync(file).size,
};
const feed = { currentRelease: version, releases: [{ version, updateTo }] };
writeFileSync('releases.json', JSON.stringify(feed, null, 2) + '\n');
JS
)
echo "Staged $out. Verify the public ZIP before publishing releases.json."
