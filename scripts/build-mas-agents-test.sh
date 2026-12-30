#!/bin/sh
# A test build of the Mac App Store edition with the agent server inside the app
# (the agents-embedded feature), to try in the sandbox on this Mac. It is an app
# of its own, "NeuroVue Agents Test" (org.neurovue.agentstest), so an installed
# NeuroVue, its data and its Quick Look previews are left alone, and it is signed
# ad hoc, so it can't be uploaded. docs/mas-agents-test.md has the checks.
# Usage: scripts/build-mas-agents-test.sh [target]   (default: this Mac's)
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
target=${1:-$(rustc -vV | sed -n 's/^host: //p')}
ent="$root/src-tauri/mas"
name="NeuroVue Agents Test"

cd "$root"
bunx tauri build --target "$target" --bundles app --no-sign --config '{
  "productName": "NeuroVue Agents Test",
  "identifier": "org.neurovue.agentstest",
  "build": {"beforeBuildCommand": "bun run ensure-niimath && sh scripts/build-mcp-embedded.sh && bun run build"},
  "bundle": {
    "externalBin": ["binaries/niimath"],
    "macOS": {"files": {
      "PlugIns/NeuroVuePreview.appex": null,
      "PlugIns/NeuroVueThumbnail.appex": null
    }}
  }
}' -- --no-default-features --features agents-embedded

app="$root/src-tauri/target/$target/release/bundle/macos/$name.app"
# Not a handler for anyone's scans, and no say in what the file types are.
for key in CFBundleDocumentTypes UTExportedTypeDeclarations UTImportedTypeDeclarations; do
  /usr/libexec/PlistBuddy -c "Delete :$key" "$app/Contents/Info.plist" 2>/dev/null || true
done

codesign --force --sign - --entitlements "$ent/Helper.entitlements" \
  "$app/Contents/MacOS/niimath"
codesign --force --sign - --entitlements "$ent/NeuroVue.entitlements" "$app"
codesign --verify --deep --strict "$app"
echo "$app"
