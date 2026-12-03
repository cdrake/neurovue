#!/bin/sh
# Mac App Store build (#93): sandboxed, without the terminal and Pipelines.
# Signs inside out (helpers, Quick Look extensions, app). Without identities it
# signs ad hoc, which runs the sandbox locally but can't be uploaded.
# Usage: [APPLE_SIGNING_IDENTITY="Apple Distribution: ..."
#         INSTALLER_IDENTITY="3rd Party Mac Developer Installer: ..."
#         PROVISIONING_PROFILE=NeuroVue_Mac_App_Store.provisionprofile]
#        scripts/build-mas.sh [target]   (default universal-apple-darwin)
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
target=${1:-universal-apple-darwin}
identity=${APPLE_SIGNING_IDENTITY:--}
profile=${PROVISIONING_PROFILE:-}
ent="$root/src-tauri/mas"
work=$(mktemp -d)

# Quick Look extensions sign with the identity in beforeBuildCommand; the app
# itself is signed below, not by Tauri.
cd "$root"
bunx tauri build --target "$target" --bundles app --no-sign -- --no-default-features

app="$root/src-tauri/target/$target/release/bundle/macos/NeuroVue.app"
app_ent="$ent/NeuroVue.entitlements"
if [ -n "$profile" ]; then
  cp "$profile" "$app/Contents/embedded.provisionprofile"
  # A distribution signature must carry the profile's app and team ids.
  security cms -D -i "$profile" >"$work/profile.plist"
  cp "$app_ent" "$work/NeuroVue.entitlements"
  app_ent="$work/NeuroVue.entitlements"
  for key in com.apple.application-identifier com.apple.developer.team-identifier; do
    value=$(/usr/libexec/PlistBuddy -c "Print :Entitlements:$key" "$work/profile.plist")
    /usr/libexec/PlistBuddy -c "Add :$key string $value" "$app_ent"
  done
fi

for helper in niimath neurovue-mcp; do
  codesign --force --sign "$identity" --entitlements "$ent/Helper.entitlements" \
    "$app/Contents/MacOS/$helper"
done
for appex in "$app"/Contents/PlugIns/*.appex; do
  codesign --force --sign "$identity" \
    --entitlements "$root/src-tauri/quicklook/QuickLook.entitlements" "$appex"
done
codesign --force --sign "$identity" --entitlements "$app_ent" "$app"
codesign --verify --deep --strict "$app"

if [ -n "${INSTALLER_IDENTITY:-}" ]; then
  version=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' src-tauri/tauri.conf.json | head -1)
  pkg="$root/src-tauri/target/$target/release/bundle/NeuroVue_${version}_mas.pkg"
  productbuild --component "$app" /Applications --sign "$INSTALLER_IDENTITY" "$pkg"
  echo "$pkg"
else
  echo "$app"
fi
