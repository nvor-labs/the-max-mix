#!/usr/bin/env bash
# Builds the bundle from a base layer and the packed artefacts (pack-artefacts.sh), in the folder <work>:
#
#   scripts/ci/build-bundle.sh <base.tar.zst> <artefacts.tar.zst> <channel> <work>
#
# With PUBLISH=true it signs with the key in $RAUC_SIGNING_KEY_B64 and leaves <work>/out. Otherwise it is a check build:
# signed with a throwaway key, whose certificate it leaves as <work>/check.cert.pem, and with a promotion of the bundle
# to v0.0.0 in <work>/promoted, which otherwise first runs on a stable release. The key is gone when it ends.
# Run it at the top of the repository, as a user who may sudo. GitHub's bundle.yml and GitLab's pipeline both build
# with it.
set -euo pipefail

if [[ $# -ne 4 ]]; then
  echo "Usage: $0 <base.tar.zst> <artefacts.tar.zst> <channel> <work>" >&2
  exit 1
fi
base=$1
artefacts=$2
channel=$3
work=$4

# What a job that is run again left. The build's folders are root's.
sudo rm -rf "$work/artefacts" "$work/out" "$work/promoted"
mkdir "$work/artefacts"
tar --extract --zstd --file="$artefacts" --directory="$work/artefacts"
key=$work/signing.key.pem
trap 'rm -f "$key"' EXIT
if [[ ${PUBLISH:-} == true ]]; then
  if [[ -z ${RAUC_SIGNING_KEY_B64:-} ]]; then
    echo "::error::OpenBao gave no RAUC_SIGNING_KEY_B64 (secret/the-max-mix/rauc#signing_key_base64)"
    exit 1
  fi
  if [[ ! -f image/rootfs/etc/rauc/keyring.pem ]]; then
    echo "::error::image/rootfs/etc/rauc/keyring.pem is missing: the Pis could not check a signed bundle"
    exit 1
  fi
  (umask 077 && base64 --decode <<< "$RAUC_SIGNING_KEY_B64" > "$key")
  unset RAUC_SIGNING_KEY_B64
else
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
    -subj '/CN=THE MAX MIX check build' -keyout "$key" -out "$work/check.cert.pem" 2> /dev/null
  export RAUC_CERT=$work/check.cert.pem
fi
sudo env RAUC_KEY="$key" RAUC_CERT="${RAUC_CERT:-}" image/build.sh bundle "$base" "$work/artefacts" "$channel" "$work/out"
# A check build also tries a promotion on its bundle.
if [[ ${PUBLISH:-} != true ]]; then
  sudo env RAUC_KEY="$key" RAUC_CERT="$RAUC_CERT" RAUC_KEYRING="$RAUC_CERT" image/build.sh promote \
    "$work/out/the-max-mix.raucb" v0.0.0 production "$work/promoted"
fi
rm -f "$key"
