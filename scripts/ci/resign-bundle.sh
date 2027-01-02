#!/usr/bin/env bash
# Signs a check build's bundle again with the real key in $RAUC_SIGNING_KEY_B64, and the app on its own with it, without
# building or packing either again: only the signatures change.
#
#   scripts/ci/resign-bundle.sh <check.cert.pem> <out> <signed>
#
# <out> is what build-bundle.sh built and <check.cert.pem> the throwaway certificate it left, which the bundle has to
# check out against first. <signed> is made anew and gets the same files as <out>. The key is gone when it ends.
# Run it at the top of the repository, as a user who may sudo.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <check.cert.pem> <out> <signed>" >&2
  exit 1
fi
check_cert=$1
out=$2
signed=$3
keyring=image/rootfs/etc/rauc/keyring.pem

if [[ -z ${RAUC_SIGNING_KEY_B64:-} ]]; then
  echo "::error::OpenBao gave no RAUC_SIGNING_KEY_B64 (secret/the-max-mix/rauc#signing_key_base64)" >&2
  exit 1
fi
if [[ ! -f $keyring ]]; then
  echo "::error::$keyring is missing: the Pis could not check a signed bundle" >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
key=$work/signing.key.pem
(umask 077 && base64 --decode <<< "$RAUC_SIGNING_KEY_B64" > "$key")
unset RAUC_SIGNING_KEY_B64

# What a job that is run again left: rauc writes over no bundle. Root's, as the build's folders are.
sudo rm -rf "$signed"
sudo mkdir -p "$signed"
# rauc checks the new signature too, and by --keyring, the throwaway certificate, unless it is given another.
sudo rauc resign --keyring="$check_cert" --signing-keyring="$keyring" --cert="$keyring" --key="$key" \
  "$out/the-max-mix.raucb" "$signed/the-max-mix.raucb"
sudo cp "$out/the-max-mix.app.tar.gz" "$out/the-max-mix.app.json" "$signed/"
sudo openssl dgst -sha256 -sign "$key" -out "$signed/the-max-mix.app.json.sig" "$signed/the-max-mix.app.json"
