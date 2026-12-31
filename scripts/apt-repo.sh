#!/bin/sh
# Makes the signed apt repository that release-linux.yml publishes as the assets
# of the `apt` release: the .deb, its index, and the neurovue.sources people
# install. Signs with the only secret key in the GnuPG keyring.
# Usage: scripts/apt-repo.sh <tauri .deb> <output folder>
# Needs Debian or Ubuntu with apt-utils and gnupg.
# shortcut: holds only the newest version; index several if anyone needs to pin.
set -eu

deb=$1
out=$2
url=${APT_REPO_URL:-https://github.com/cdrake/neurovue/releases/download/apt/}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$out"

# Tauri names the package after productName, "neuro-vue", with no way to set it.
dpkg-deb -R "$deb" "$work/pkg"
sed -i 's/^Package: neuro-vue$/Package: neurovue\nConflicts: neuro-vue\nReplaces: neuro-vue/' \
  "$work/pkg/DEBIAN/control"
grep -qx 'Package: neurovue' "$work/pkg/DEBIAN/control"
dpkg-deb --root-owner-group -b "$work/pkg" "$out"

cd "$out"
apt-ftparchive packages . | sed 's|^Filename: \./|Filename: |' >Packages
apt-ftparchive -o APT::FTPArchive::Release::Origin=NeuroVue \
  -o APT::FTPArchive::Release::Label=NeuroVue \
  -o APT::FTPArchive::Release::Architectures=amd64 \
  release . >"$work/Release"
gpg --batch --yes --clearsign -o InRelease "$work/Release"

# The key goes inside the .sources file (apt 2.4+), so setup is one download.
{
  printf 'Types: deb\nURIs: %s\nSuites: ./\nArchitectures: amd64\nSigned-By:\n' "$url"
  gpg --armor --export | sed 's/^$/./; s/^/ /'
} >neurovue.sources
