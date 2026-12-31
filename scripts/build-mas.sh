#!/bin/sh
# Mac App Store build (#93): sandboxed, without the terminal and Pipelines.
# Signs inside out (helpers, Quick Look extensions, app). Without identities it
# signs ad hoc, which runs the sandbox locally but can't be uploaded.
# Usage: [APPLE_SIGNING_IDENTITY="Apple Distribution: ..."
#         INSTALLER_IDENTITY="3rd Party Mac Developer Installer: ..."
#         PROFILE_DIR=<folder of Mac App Store .provisionprofile files>]
#        scripts/build-mas.sh [target]   (default universal-apple-darwin)
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
target=${1:-universal-apple-darwin}
identity=${APPLE_SIGNING_IDENTITY:--}
profiles=${PROFILE_DIR:-}
ent="$root/src-tauri/mas"
work=$(mktemp -d)

# Quick Look extensions sign with the identity in beforeBuildCommand; the app
# itself is signed below, not by Tauri.
cd "$root"
bunx tauri build --target "$target" --bundles app --no-sign \
  -- --no-default-features --features agents

app="$root/src-tauri/target/$target/release/bundle/macos/NeuroVue.app"
# The system ICU is a non-public API, and App Review rejects a program that links
# it (2.5.1), as the agent server did when it was built with Bun.
find "$app/Contents" -type f -perm -u+x >"$work/programs"
while IFS= read -r program; do
  if otool -L "$program" | grep -q 'libicu'; then
    echo "$program links the system ICU, which App Review rejects" >&2
    exit 1
  fi
done <"$work/programs"

# Embeds the PROFILE_DIR profile for the bundle's id and prints the
# entitlements to sign it with: a distribution signature must carry the
# profile's app and team ids.
entitlements() { # bundle base-entitlements
  [ -n "$profiles" ] || { echo "$2"; return; }
  id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist")
  out="$work/$id.entitlements"
  cp "$2" "$out"
  for p in "$profiles"/*.provisionprofile; do
    security cms -D -i "$p" >"$work/profile.plist"
    app_id=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.application-identifier' "$work/profile.plist")
    [ "${app_id#*.}" = "$id" ] || continue
    cp "$p" "$1/Contents/embedded.provisionprofile"
    # A downloaded profile is quarantined, which the App Store rejects (91109).
    xattr -c "$1/Contents/embedded.provisionprofile"
    for key in com.apple.application-identifier com.apple.developer.team-identifier; do
      value=$(/usr/libexec/PlistBuddy -c "Print :Entitlements:$key" "$work/profile.plist")
      /usr/libexec/PlistBuddy -c "Add :$key string $value" "$out"
    done
    echo "$out"
    return
  done
  echo "no profile for $id in $profiles" >&2
  return 1
}

for helper in niimath; do
  codesign --force --sign "$identity" --entitlements "$ent/Helper.entitlements" \
    "$app/Contents/MacOS/$helper"
done
for appex in "$app"/Contents/PlugIns/*.appex; do
  appex_ent=$(entitlements "$appex" "$root/src-tauri/quicklook/QuickLook.entitlements")
  codesign --force --sign "$identity" --entitlements "$appex_ent" "$appex"
done
app_ent=$(entitlements "$app" "$ent/NeuroVue.entitlements")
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
