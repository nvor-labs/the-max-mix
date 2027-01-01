#!/usr/bin/env bash
# Checks a promoted bundle that a throwaway key signed: that the promotion changed what it must, and only that, which
# is the app's config.json and release.env, in the bundle and in the app on its own.
#
#   scripts/ci/check-promoted.sh <work> [<version>]
#
# <work> holds promoted/ (image/build.sh promote's output) and check.cert.pem, the throwaway key's certificate.
# <version> is the release it was promoted to, v0.0.0 unless given. The unpacked bundle stays in <work>/promote-check.
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "Usage: $0 <work> [<version>]" >&2
  exit 1
fi
work=$1
promoted_to=${2:-v0.0.0}

check=$work/promote-check
sudo rm -rf "$check"
sudo rauc extract --keyring="$work/check.cert.pem" "$work/promoted/the-max-mix.raucb" "$check"
version=$(sudo sed -n 's/^version=//p' "$check/manifest.raucm")
config=$(sudo debugfs -R 'cat /opt/the-max-mix/app/config.json' "$check/rootfs.ext4" 2> /dev/null)
release=$(sudo debugfs -R 'cat /usr/lib/the-max-mix/release.env' "$check/rootfs.ext4" 2> /dev/null)
app=$(jq -r .version "$work/promoted/the-max-mix.app.json")
app_config=$(tar --extract --gzip --to-stdout --file="$work/promoted/the-max-mix.app.tar.gz" app/config.json)
expected=$(image/build.sh app-config production "$promoted_to")
fail() {
  echo "::error::Promote: $*"
  exit 1
}
[[ $version == "$promoted_to"+* ]] || fail "the manifest's version is $version"
[[ $app == "$version" ]] || fail "app.json says $app, the manifest $version"
[[ $(jq -S . <<< "$config") == $(jq -S . <<< "$expected") ]] || fail "the bundle's config.json is $config"
[[ $(jq -S . <<< "$app_config") == $(jq -S . <<< "$expected") ]] || fail "the app's config.json is $app_config"
grep -qx "KIOSK_RELEASE_REF=$promoted_to" <<< "$release" || fail "release.env is: $release"
echo "Promoted $version: config.json and release.env as expected"
