#!/usr/bin/env bash
# Checks a bundle that the real key signed as a Pi would, against the keyring the Pis have, and the app on its own
# against that keyring's key:
#
#   scripts/ci/check-signed.sh <out>
#
# <out> is image/build.sh bundle's output. Run it at the top of the repository, as a user who may sudo.
set -euo pipefail
# cspell:ignore noout

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <out>" >&2
  exit 1
fi
out=$1
keyring=image/rootfs/etc/rauc/keyring.pem

sudo rauc info --keyring="$keyring" "$out/the-max-mix.raucb" > /dev/null
key=$(mktemp)
trap 'rm -f "$key"' EXIT
openssl x509 -in "$keyring" -pubkey -noout > "$key"
openssl dgst -sha256 -verify "$key" -signature "$out/the-max-mix.app.json.sig" "$out/the-max-mix.app.json" > /dev/null
echo "The Pis' keyring accepts the bundle and the app: $(jq --raw-output .version "$out/the-max-mix.app.json")"
