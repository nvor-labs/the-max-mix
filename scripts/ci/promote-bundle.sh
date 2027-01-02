#!/usr/bin/env bash
# Makes the stable bundle from a beta release's, for a promotion in GitLab's pipeline:
#
#   scripts/ci/promote-bundle.sh <beta tag> <work>
#
# It downloads the bundle the beta release names, checks it against the Pis' keyring and makes the stable bundle, which
# a throwaway key signs: the signed job puts the real key's signature on it when it is released (resign-bundle.sh), so
# this needs no secret. <work>/promoted and <work>/check.cert.pem are then what that and check-promoted.sh and
# check-cards.sh read. Run it at the top of the repository, as a user who may sudo.
set -euo pipefail
# cspell:ignore redir

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <beta tag> <work>" >&2
  exit 1
fi
beta=$1
work=$2
releases=https://github.com/nvor-labs/the-max-mix/releases/download

if [[ ! $beta =~ ^(v[0-9]+\.[0-9]+\.[0-9]+)-beta(\.[0-9]+)?$ ]]; then
  echo "Give a beta release tag such as v1.2.3-beta or v1.2.3-beta.2, got: $beta" >&2
  exit 1
fi
stable=${BASH_REMATCH[1]}

fetch() {
  curl --proto =https --proto-redir =https --fail --silent --show-error --location --retry 3 "$@"
}

# bundle.txt names the release's bundle.
bundle=$(fetch "$releases/$beta/bundle.txt")
if [[ $bundle != "$releases/$beta/"*.raucb ]]; then
  echo "$beta's bundle.txt names no bundle of that release: $bundle" >&2
  exit 1
fi
sudo rm -rf "$work/beta.raucb" "$work/promoted"
fetch --output "$work/beta.raucb" "$bundle"

key=$work/signing.key.pem
trap 'rm -f "$key"' EXIT
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
  -subj '/CN=THE MAX MIX check build' -keyout "$key" -out "$work/check.cert.pem" 2> /dev/null
# RAUC, run as root, refuses a bundle another user could change while it is read ("unsafe bundle uid").
sudo chown root:root "$work/beta.raucb"
sudo env RAUC_KEY="$key" RAUC_CERT="$work/check.cert.pem" image/build.sh promote "$work/beta.raucb" "$stable" \
  production "$work/promoted"
rm -f "$key"
sudo rm -f "$work/beta.raucb"
echo "Made $stable from $beta, signed with a throwaway key"
