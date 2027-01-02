#!/usr/bin/env bash
# Prints the tag of the latest release on GitHub, or none when there is no release yet:
#
#   scripts/ci/latest-release.sh
#
# It asks the address that stable Pis follow to their release (server/src/image-update.ts), and needs no token.
set -euo pipefail

releases=https://github.com/${GH_REPO:-nvor-labs/the-max-mix}/releases
address=$(curl --proto =https --fail --silent --show-error --retry 3 --output /dev/null --write-out '%{redirect_url}' \
  "$releases/latest")
case $address in
  "$releases/tag/"*) echo "${address#"$releases/tag/"}" ;;
  "$releases") echo none ;;
  *)
    echo "GitHub does not say which release is the latest: $releases/latest leads to '$address'" >&2
    exit 1
    ;;
esac
